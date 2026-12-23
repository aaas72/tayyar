import { createHash, randomUUID } from 'node:crypto';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { AuditChainStatusSchema, AuditLogPageSchema, AuditVerifyResultSchema } from '@tayyar/shared';
import type { AuditLog, PrismaClient, User } from '../src/generated/prisma/client.js';
import { AuditChainService } from '../src/modules/audit/audit-chain.service.js';
import { AuditService } from '../src/modules/audit/audit.service.js';
import { appClient, attempt, migratorClient } from './helpers/db.js';
import { activeSession, as, createTestApp, createUser, type TestApp } from './helpers/app.js';

/**
 * jsonb's text form, written independently of PostgreSQL: keys ordered by
 * length then bytes, ", " and ": " separators. This is the documented
 * canonical form (ADR-049 §1), so anyone can recompute the chain.
 */
function jsonbText(v: unknown): string {
  if (v === null || v === undefined) return 'null';
  if (Array.isArray(v)) return `[${v.map(jsonbText).join(', ')}]`;
  if (typeof v === 'object') {
    const keys = Object.keys(v as object).sort((a, b) => Buffer.byteLength(a) - Buffer.byteLength(b) || Buffer.compare(Buffer.from(a), Buffer.from(b)));
    return `{${keys.map((k) => `${JSON.stringify(k)}: ${jsonbText((v as Record<string, unknown>)[k])}`).join(', ')}}`;
  }
  return JSON.stringify(v);
}

function canonical(r: AuditLog): string {
  const iso = r.occurredAt.toISOString(); // millisecond precision from the app; the database keeps microseconds
  return jsonbText({
    seq: Number(r.seq),
    id: r.id,
    occurred_at: `${iso.slice(0, 23)}000Z`,
    actor_id: r.actorId,
    actor_username: r.actorUsername,
    actor_type: r.actorType,
    admin_override: r.adminOverride,
    action: r.action,
    target_type: r.targetType,
    target_id: r.targetId,
    namespace_id: r.namespaceId,
    repository_id: r.repositoryId,
    ip: r.ip === null ? null : r.ip.includes('/') ? r.ip : `${r.ip}/32`,
    user_agent: r.userAgent,
    request_id: r.requestId,
    metadata: r.metadata,
  });
}

/** ADR-049: hash chain in the database, verification, anchors, audit UI API. */
describe('Audit chain (e2e)', () => {
  let t: TestApp;
  let chain: AuditChainService;
  let app: PrismaClient;
  let migrator: PrismaClient;
  let anchorDir: string;
  let admin: User;
  let auditor: User;
  let user: User;
  const s: Record<string, ReturnType<typeof as>> = {};
  const audit = new AuditService();

  /** One record with a unique request id; returns its row. */
  const record = async (extra: { userAgent?: string; username?: string } = {}) => {
    const requestId = randomUUID();
    await audit.record(app, {
      action: 'session.revoked',
      actor: extra.username ? { type: 'USER', id: null, username: extra.username } : { type: 'SYSTEM' },
      client: { ip: '192.0.2.7', userAgent: extra.userAgent ?? 'e2e-chain', requestId },
      metadata: { reason: 'e2e', n: 3, nested: { b: true, a: ['x', 1] } },
    });
    return app.auditLog.findFirstOrThrow({ where: { requestId } });
  };

  /** Seals until the given rows are sealed (other test files may hold a transaction open for a moment). */
  const sealUntil = async (...seqs: bigint[]) => {
    for (let i = 0; i < 40; i++) {
      await chain.seal();
      const left = await app.auditLog.count({ where: { seq: { in: seqs }, chainHash: null } });
      if (left === 0) return;
      await new Promise((r) => setTimeout(r, 100));
    }
    throw new Error('records were not sealed');
  };

  beforeAll(async () => {
    anchorDir = mkdtempSync(join(tmpdir(), 'tayyar-anchor-'));
    t = await createTestApp({ AUDIT_ANCHOR_FILE: join(anchorDir, 'anchors.jsonl') });
    chain = t.app.get(AuditChainService);
    app = appClient();
    migrator = migratorClient();
    admin = await createUser(t, { role: 'ADMIN' });
    auditor = await createUser(t, { role: 'AUDITOR' });
    user = await createUser(t);
    for (const [k, u] of [['admin', admin], ['auditor', auditor], ['user', user]] as const) s[k] = as(t, await activeSession(t, u));
  });

  afterAll(async () => {
    await app.$disconnect();
    await migrator.$disconnect();
    await t.close();
    rmSync(anchorDir, { recursive: true, force: true });
  });

  it('seals in seq order with the documented hash: sha256(previous hash || canonical row)', async () => {
    const a = await record();
    const b = await record();
    await sealUntil(a.seq, b.seq);
    const [ra, rb] = await Promise.all([app.auditLog.findUniqueOrThrow({ where: { seq: a.seq } }), app.auditLog.findUniqueOrThrow({ where: { seq: b.seq } })]);
    const prevOfA = await app.auditLog.findFirstOrThrow({ where: { seq: { lt: a.seq }, chainHash: { not: null } }, orderBy: { seq: 'desc' } }).catch(() => null);
    const before = prevOfA?.chainHash ? Buffer.from(prevOfA.chainHash) : Buffer.alloc(32);
    // Only if nothing sits between them (another file may have written in between): recompute both.
    const between = await app.auditLog.count({ where: { seq: { gt: prevOfA?.seq ?? 0n, lt: a.seq } } });
    if (between === 0) {
      const ha = createHash('sha256').update(before).update(canonical(ra)).digest();
      expect(Buffer.from(ra.chainHash!).equals(ha)).toBe(true);
    }
    const mid = await app.auditLog.count({ where: { seq: { gt: a.seq, lt: b.seq } } });
    if (mid === 0) {
      const hb = createHash('sha256').update(Buffer.from(ra.chainHash!)).update(canonical(rb)).digest();
      expect(Buffer.from(rb.chainHash!).equals(hb)).toBe(true);
    }
    expect(ra.sealedAt).not.toBeNull();
  });

  it('tayyar_app cannot write the seal columns, change a sealed record or read the sealer state', async () => {
    const r = await record();
    await sealUntil(r.seq);
    const write = await attempt(app, (tx) => tx.$executeRaw`UPDATE audit_logs SET chain_hash = NULL WHERE seq = ${r.seq}`);
    expect(write?.message).toMatch(/permission denied/i);
    const state = await attempt(app, (tx) => tx.$executeRaw`UPDATE audit_seal_state SET horizon_seq = 0`);
    expect(state?.message).toMatch(/permission denied/i);
    const read = await attempt(app, (tx) => tx.$queryRaw`SELECT * FROM audit_seal_state`);
    expect(read?.message).toMatch(/permission denied/i);
  });

  it('even the schema owner, with the sealing flag set, cannot change anything but an unsealed seal', async () => {
    const r = await record();
    await sealUntil(r.seq);
    const changed = await attempt(migrator, async (tx) => {
      await tx.$executeRaw`SELECT set_config('tayyar.audit_sealing', 'on', true)`;
      await tx.$executeRaw`UPDATE audit_logs SET action = 'auth.logout' WHERE seq = ${r.seq}`;
    });
    expect(changed?.message).toMatch(/append-only/);
    const reseal = await attempt(migrator, async (tx) => {
      await tx.$executeRaw`SELECT set_config('tayyar.audit_sealing', 'on', true)`;
      await tx.$executeRaw`UPDATE audit_logs SET chain_hash = sha256('x'::bytea), sealed_at = now() WHERE seq = ${r.seq}`;
    });
    expect(reseal?.message).toMatch(/append-only/);
    const deleted = await attempt(migrator, (tx) => tx.$executeRaw`DELETE FROM audit_logs WHERE seq = ${r.seq}`);
    expect(deleted?.message).toMatch(/append-only/);
  });

  // Tampering happens in a transaction that is always rolled back: the shared chain stays intact.
  const tampered = async (change: (tx: Parameters<Parameters<PrismaClient['$transaction']>[0]>[0]) => Promise<unknown>) => {
    let result: { first_bad_seq: bigint | null; reason: string | null } | undefined;
    await attempt(migrator, async (tx) => {
      await tx.$executeRaw`ALTER TABLE audit_logs DISABLE TRIGGER audit_logs_no_update_delete`;
      await change(tx);
      [result] = await tx.$queryRaw<{ first_bad_seq: bigint | null; reason: string | null }[]>`SELECT first_bad_seq, reason FROM audit_verify()`;
    });
    return result!;
  };

  it('a changed record is found by verification', async () => {
    const r = await record();
    await sealUntil(r.seq);
    const before = await app.$queryRaw<{ first_bad_seq: bigint | null }[]>`SELECT first_bad_seq FROM audit_verify()`;
    expect(before[0]!.first_bad_seq).toBeNull();
    const result = await tampered((tx) => tx.$executeRaw`UPDATE audit_logs SET metadata = '{"reason": "changed"}' WHERE seq = ${r.seq}`);
    expect(result).toEqual({ first_bad_seq: r.seq, reason: 'hash_mismatch' });
  });

  it('a deleted record is found: the next record no longer follows', async () => {
    const a = await record();
    const b = await record();
    await sealUntil(a.seq, b.seq);
    const next = await app.auditLog.findFirstOrThrow({ where: { seq: { gt: a.seq }, chainHash: { not: null } }, orderBy: { seq: 'asc' } });
    const result = await tampered((tx) => tx.$executeRaw`DELETE FROM audit_logs WHERE seq = ${a.seq}`);
    expect(result).toEqual({ first_bad_seq: next.seq, reason: 'hash_mismatch' });
  });

  it('a horizon restored from another cluster (a future transaction id) does not stop sealing', async () => {
    // A backup restored into a new cluster: the stored horizon is far ahead of
    // this cluster's transaction counter.
    await migrator.$executeRaw`
      INSERT INTO audit_seal_state (id, horizon_seq, horizon_xid)
      VALUES (1, (SELECT last_value FROM audit_logs_seq_seq), pg_snapshot_xmax(pg_current_snapshot())::text::bigint + 50000000)
      ON CONFLICT (id) DO UPDATE SET horizon_xid = EXCLUDED.horizon_xid`;
    expect(await migrator.$queryRaw<{ n: bigint }[]>`SELECT count(*) AS n FROM audit_seal_state WHERE horizon_xid > pg_snapshot_xmax(pg_current_snapshot())::text::bigint`).toEqual([{ n: 1n }]);
    const r = await record();
    await sealUntil(r.seq);
    const [{ n }] = await migrator.$queryRaw<{ n: bigint }[]>`SELECT count(*) AS n FROM audit_seal_state WHERE horizon_xid > pg_snapshot_xmax(pg_current_snapshot())::text::bigint`;
    expect(n).toBe(0n);
  });

  it('a record left unsealed between sealed ones is reported as late', async () => {
    const a = await record();
    const b = await record();
    await sealUntil(a.seq, b.seq);
    let late = 0n;
    await attempt(migrator, async (tx) => {
      await tx.$executeRaw`ALTER TABLE audit_logs DISABLE TRIGGER audit_logs_no_update_delete`;
      await tx.$executeRaw`UPDATE audit_logs SET chain_hash = NULL, sealed_at = NULL WHERE seq = ${a.seq}`;
      [{ late }] = await tx.$queryRaw<{ late: bigint }[]>`SELECT late FROM audit_verify()`;
    });
    expect(late).toBeGreaterThanOrEqual(1n);
  });

  it('anchors: each seal appends the newest hash; a rewritten chain no longer matches its anchor', async () => {
    const r = await record();
    await sealUntil(r.seq);
    const file = join(anchorDir, 'anchors.jsonl');
    const lines = readFileSync(file, 'utf8').trim().split('\n').map((l) => JSON.parse(l) as { seq: string; hash: string });
    expect(lines.length).toBeGreaterThan(0);
    const last = lines.at(-1)!;
    const row = await app.auditLog.findUniqueOrThrow({ where: { seq: BigInt(last.seq) } });
    expect(Buffer.from(row.chainHash!).toString('hex')).toBe(last.hash);

    const ok = AuditVerifyResultSchema.parse((await s.auditor!.post('/api/v1/admin/audit-logs/verify').expect(200)).body);
    expect(ok.firstBadSeq).toBeNull();
    expect(ok.anchors).toMatchObject({ configured: true, unreadable: false, findings: [] });
    expect(ok.anchors.checked).toBe(lines.length);

    // As if the database chain had been recomputed after the anchor was written.
    writeFileSync(file, `${JSON.stringify({ ...last, hash: 'ab'.repeat(32) })}\n${JSON.stringify({ seq: '999999999999', hash: 'cd'.repeat(32), at: last.hash })}\n`);
    const bad = AuditVerifyResultSchema.parse((await s.admin!.post('/api/v1/admin/audit-logs/verify').expect(200)).body);
    expect(bad.ok).toBe(false);
    expect(bad.anchors.findings).toEqual([
      { seq: last.seq, problem: 'mismatch' },
      { seq: '999999999999', problem: 'missing' },
    ]);
    const run = await app.maintenanceRun.findFirstOrThrow({ where: { kind: 'audit_verify', triggeredById: admin.id }, orderBy: { startedAt: 'desc' } });
    expect(run.status).toBe('FAILED');
    expect(await app.auditLog.count({ where: { action: 'audit.verified', actorId: admin.id } })).toBe(1);

    const status = AuditChainStatusSchema.parse((await s.auditor!.get('/api/v1/admin/audit-logs/chain').expect(200)).body);
    expect(status.anchorFileConfigured).toBe(true);
    expect(status.lastVerification?.ok).toBe(false);
    expect(BigInt(status.lastSealedSeq!)).toBeGreaterThanOrEqual(r.seq);
  });

  it('list filters: action prefix, actor, date range; entries say whether they are sealed', async () => {
    const name = `ghost-${randomUUID().slice(0, 8)}`;
    const r = await record({ username: name });
    const page = AuditLogPageSchema.parse((await s.auditor!.get(`/api/v1/admin/audit-logs?actor=${name}&action=session.`).expect(200)).body);
    expect(page.items.map((i) => i.seq)).toEqual([r.seq.toString()]);
    expect(page.items[0]).toMatchObject({ actorUsername: name, userAgent: 'e2e-chain', sealed: false, ip: '192.0.2.7' });
    const today = new Date().toISOString().slice(0, 10);
    const inRange = AuditLogPageSchema.parse((await s.admin!.get(`/api/v1/admin/audit-logs?actor=${name}&from=${today}&to=${today}`).expect(200)).body);
    expect(inRange.items).toHaveLength(1);
    const before = AuditLogPageSchema.parse((await s.admin!.get(`/api/v1/admin/audit-logs?actor=${name}&to=2020-01-01`).expect(200)).body);
    expect(before.items).toHaveLength(0);
    const other = AuditLogPageSchema.parse((await s.admin!.get(`/api/v1/admin/audit-logs?actor=${name}&action=auth.`).expect(200)).body);
    expect(other.items).toHaveLength(0);
    await s.admin!.get('/api/v1/admin/audit-logs?action=DROP%20TABLE').expect(400);
    await s.admin!.get('/api/v1/admin/audit-logs?from=yesterday').expect(400);
  });

  it('repository filter matches records of that repository by full name', async () => {
    await t.prisma.namespace.create({ data: { path: admin.username, kind: 'USER', userId: admin.id } });
    const repo = (await s.admin!.post(`/api/v1/repos/${admin.username}`, { slug: 'denetim' }).expect(201)).body as { id: string };
    const page = AuditLogPageSchema.parse((await s.auditor!.get(`/api/v1/admin/audit-logs?repository=${admin.username}/denetim`).expect(200)).body);
    expect(page.items.length).toBeGreaterThan(0);
    expect(page.items.every((i) => i.repositoryId === repo.id)).toBe(true);
    expect(page.items.map((i) => i.action)).toContain('repository.created');
    const none = AuditLogPageSchema.parse((await s.auditor!.get(`/api/v1/admin/audit-logs?repository=${admin.username}/yok`).expect(200)).body);
    expect(none.items).toEqual([]);
  });

  it('export: CSV with formula cells neutralised, NDJSON, both recorded in the audit log', async () => {
    const name = `export-${randomUUID().slice(0, 8)}`;
    await record({ username: name, userAgent: '=HYPERLINK("http://evil.invalid","x")' });
    await record({ username: name, userAgent: '+1, "quoted"' });
    const csv = await s.auditor!.get(`/api/v1/admin/audit-logs/export?format=csv&actor=${name}`).expect(200);
    expect(csv.headers['content-type']).toMatch(/^text\/csv/);
    expect(csv.headers['content-disposition']).toMatch(/^attachment; filename="tayyar-audit-.*\.csv"$/);
    expect(csv.headers['x-audit-rows']).toBe('2');
    const lines = csv.text.replace(/^﻿/, '').trim().split('\r\n');
    expect(lines[0]).toBe('seq,occurred_at,actor_type,actor_username,actor_id,action,target_type,target_id,namespace_id,repository_id,admin_override,ip,user_agent,request_id,metadata,sealed');
    expect(lines).toHaveLength(3);
    expect(lines[1]).toContain(`"'=HYPERLINK(""http://evil.invalid"",""x"")"`);
    expect(lines[2]).toContain(`"'+1, ""quoted"""`);

    const nd = await s.admin!
      .get(`/api/v1/admin/audit-logs/export?format=ndjson&actor=${name}`)
      .buffer(true)
      .parse((res, cb) => {
        let text = '';
        res.on('data', (c: Buffer) => (text += c.toString()));
        res.on('end', () => cb(null, text));
      })
      .expect(200);
    const rows = (nd.body as string).trim().split('\n').map((l) => JSON.parse(l) as { actorUsername: string; userAgent: string });
    expect(rows.map((r) => r.userAgent)).toEqual(['=HYPERLINK("http://evil.invalid","x")', '+1, "quoted"']);

    const exported = await app.auditLog.findMany({ where: { action: 'audit.exported', actorId: { in: [auditor.id, admin.id] } }, orderBy: { seq: 'asc' } });
    expect(exported.map((e) => (e.metadata as { format: string; rows: number }).format)).toEqual(['csv', 'ndjson']);
    expect(exported[0]!.metadata).toMatchObject({ rows: 2, truncated: false, filter: { actor: name } });
  });

  it('only ADMIN and AUDITOR: list, chain, verify and export are 403 for others', async () => {
    await s.user!.get('/api/v1/admin/audit-logs').expect(403);
    await s.user!.get('/api/v1/admin/audit-logs/chain').expect(403);
    await s.user!.post('/api/v1/admin/audit-logs/verify').expect(403);
    await s.user!.get('/api/v1/admin/audit-logs/export').expect(403);
  });
});
