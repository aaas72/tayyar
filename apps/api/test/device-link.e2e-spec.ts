import { spawn } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import request from 'supertest';
import { DEVICE_LINK_PATHS, DEVICE_LINK_TOKEN_DAYS, DeviceLinkSchema } from '@tayyar/shared';
import type { User } from '../src/generated/prisma/client.js';
import { sha256 } from '../src/core/crypto/tokens.js';
import { ORIGIN, activeSession, as, createTestApp, createUser, randomIp, type TestApp } from './helpers/app.js';

const EXCHANGE = `${DEVICE_LINK_PATHS.connect}/exchange`;

/** Runs a script with sh without blocking the event loop (the server it calls lives in this process). */
const sh = (script: string, env: Record<string, string>) =>
  new Promise<{ status: number | null; stdout: string; stderr: string }>((resolve, reject) => {
    const child = spawn('/bin/sh', ['-s'], { env, shell: false, timeout: 30_000 });
    let stdout = '';
    let stderr = '';
    child.stdout.on('data', (d: Buffer) => (stdout += d.toString()));
    child.stderr.on('data', (d: Buffer) => (stderr += d.toString()));
    child.on('error', reject);
    child.on('close', (status) => resolve({ status, stdout, stderr }));
    child.stdin.end(script);
  });

const freePort = () =>
  new Promise<number>((resolve, reject) => {
    const s = createServer();
    s.once('error', reject);
    s.listen(0, '127.0.0.1', () => {
      const { port } = s.address() as { port: number };
      s.close(() => resolve(port));
    });
  });

/** "Connect your computer" (ADR-080): one-time code → script → Git access token. */
describe('Device link (e2e)', () => {
  let t: TestApp;
  let origin: string;
  let user: User;
  let u: ReturnType<typeof as>;

  beforeAll(async () => {
    const port = await freePort();
    origin = `http://127.0.0.1:${port}`;
    // The first origin is the public address the script talks to; the second is the test helpers' Origin.
    t = await createTestApp({ APP_ORIGINS: [origin, ORIGIN] });
    await t.app.listen(port, '127.0.0.1');
    user = await createUser(t);
    u = as(t, await activeSession(t, user));
  });

  afterAll(async () => {
    await t.close();
  });

  afterEach(() => {
    t.clock.offsetMs = 0;
  });

  const issue = async (who = u) => DeviceLinkSchema.parse((await who.post(DEVICE_LINK_PATHS.issue).expect(201)).body);
  const codeOf = (url: string) => url.split('/').at(-1)!;
  const exchange = (code: string, device = 'dizustu') => request(t.http).post(EXCHANGE).set('Origin', origin).set('X-Forwarded-For', randomIp()).send({ code, device });

  it('only a session can issue a code (no anonymous caller, no token)', async () => {
    await request(t.http).post(DEVICE_LINK_PATHS.issue).set('Origin', ORIGIN).expect(401);
    const link = await issue();
    const token = (await exchange(codeOf(link.url)).expect(200)).text.split('\n')[0]!;
    const res = await request(t.http).post(DEVICE_LINK_PATHS.issue).set('Authorization', `Bearer ${token}`).expect(401);
    expect(res.body.message).toBe('pat_not_allowed');
  });

  it('issues a one-line command; the script carries the code and the address and is not cached', async () => {
    const link = await issue();
    expect(link.command).toBe(`curl -fsSL ${link.url} | sh`);
    expect(link.url).toMatch(new RegExp(`^${origin}/api/v1/connect/[A-Za-z0-9_-]{24}$`));
    expect(new Date(link.expiresAt).getTime() - Date.now()).toBeGreaterThan(9 * 60_000);
    // only the hash is stored
    const row = await t.prisma.deviceLinkCode.findFirstOrThrow({ where: { userId: user.id } });
    expect(Buffer.from(row.codeHash).equals(Buffer.from(sha256(codeOf(link.url))))).toBe(true);

    const script = await request(t.http).get(new URL(link.url).pathname).expect(200);
    expect(script.headers['content-type']).toContain('text/plain');
    expect(script.headers['cache-control']).toBe('no-store');
    expect(script.text).toContain(`CODE='${codeOf(link.url)}'`);
    expect(script.text).toContain(`ORIGIN='${origin}'`);
    expect(script.text.trimEnd().endsWith('main')).toBe(true);
    await request(t.http).get(`${DEVICE_LINK_PATHS.connect}/kisa`).expect(400);
    await request(t.http).get(`${DEVICE_LINK_PATHS.connect}/${"a'b;c".padEnd(24, 'x')}`).expect(400);
  });

  it('exchanges the code once for a Git-only token of that computer; audited without the token', async () => {
    const link = await issue();
    const code = codeOf(link.url);
    await request(t.http).post(EXCHANGE).send({ code, device: 'dizustu' }).expect(403); // no Origin
    const res = await exchange(code, 'ofis-pc').expect(200);
    expect(res.headers['content-type']).toContain('text/plain');
    const [token, username, email, name] = res.text.split('\n');
    expect([username, email, name]).toEqual([user.username, user.email, user.displayName]);
    const pat = await t.prisma.personalAccessToken.findUniqueOrThrow({ where: { tokenHash: sha256(token!) } });
    expect(pat).toMatchObject({ userId: user.id, name: 'Bilgisayar: ofis-pc', scopes: ['repository:write'], revokedAt: null });
    const days = (pat.expiresAt.getTime() - Date.now()) / 86_400_000;
    expect(Math.round(days)).toBe(DEVICE_LINK_TOKEN_DAYS);

    const again = await exchange(code, 'ofis-pc').expect(400);
    expect(again.body.message).toBe('invalid_or_expired_code');

    const used = await t.prisma.auditLog.findFirstOrThrow({ where: { action: 'device_link.used', targetId: pat.id } });
    expect(used.actorId).toBe(user.id);
    expect(used.metadata).toEqual({ device: 'ofis-pc', replaced: 0 });
    const created = await t.prisma.auditLog.findFirstOrThrow({ where: { action: 'pat.created', targetId: pat.id } });
    expect(JSON.stringify([used.metadata, created.metadata])).not.toContain(token);
  });

  it('limits guesses per address', async () => {
    const ip = randomIp();
    const guess = () => request(t.http).post(EXCHANGE).set('Origin', origin).set('X-Forwarded-For', ip).send({ code: 'y'.repeat(24), device: '' });
    for (let i = 0; i < 10; i++) await guess().expect(400);
    await guess().expect(429);
  });

  it('refuses expired, replaced and malformed codes, and users who may not sign in', async () => {
    const expired = await issue();
    t.clock.offsetMs = 10 * 60_000 + 1000;
    await exchange(codeOf(expired.url)).expect(400);
    t.clock.offsetMs = 0;

    const first = await issue();
    const second = await issue(); // a new code ends the earlier one
    await exchange(codeOf(first.url)).expect(400);
    await exchange(codeOf(second.url)).expect(200);

    await exchange('x'.repeat(24)).expect(400);
    await request(t.http).post(EXCHANGE).set('Origin', origin).send({ code: codeOf(second.url), device: 'a b;c' }).expect(400);

    const other = await createUser(t);
    const link = await issue(as(t, await activeSession(t, other)));
    await t.prisma.user.update({ where: { id: other.id }, data: { status: 'SUSPENDED' } });
    expect((await exchange(codeOf(link.url)).expect(400)).body.message).toBe('invalid_or_expired_code');
    await expect(t.prisma.personalAccessToken.count({ where: { userId: other.id } })).resolves.toBe(0);
  });

  it('linking the same computer again replaces its token', async () => {
    const owner = await createUser(t);
    const o = as(t, await activeSession(t, owner));
    const one = (await exchange(codeOf((await issue(o)).url), 'ev-pc').expect(200)).text.split('\n')[0]!;
    const two = (await exchange(codeOf((await issue(o)).url), 'ev-pc').expect(200)).text.split('\n')[0]!;
    const rows = await t.prisma.personalAccessToken.findMany({ where: { userId: owner.id, name: 'Bilgisayar: ev-pc' } });
    expect(rows).toHaveLength(2);
    expect(rows.find((r) => Buffer.from(r.tokenHash).equals(Buffer.from(sha256(one))))?.revokedAt).not.toBeNull();
    expect(rows.find((r) => Buffer.from(r.tokenHash).equals(Buffer.from(sha256(two))))?.revokedAt).toBeNull();
  });

  it('the downloaded script sets the git identity and stores the token (real sh, git and curl)', async () => {
    const link = await issue();
    const script = (await request(t.http).get(new URL(link.url).pathname).expect(200)).text;
    const home = mkdtempSync(join(tmpdir(), 'tayyar-link-'));
    try {
      // A credential helper is already chosen, so the script keeps it and nothing touches the real keychain.
      writeFileSync(join(home, '.gitconfig'), '[credential]\n\thelper = store\n');
      const env = { PATH: process.env.PATH ?? '', HOME: home, GIT_CONFIG_NOSYSTEM: '1', LC_ALL: 'C.UTF-8' };
      const run = await sh(script, env);
      expect(run.stderr).toBe('');
      expect(run.status).toBe(0);
      const out = run.stdout;
      expect(out).toContain(`✓ Bağlandı: ${user.displayName} (${user.username})`);

      const config = readFileSync(join(home, '.gitconfig'), 'utf8');
      expect(config).toContain(`name = ${user.displayName}`);
      expect(config).toContain(`email = ${user.email}`);
      expect(config).toContain(`username = ${user.username}`);
      // what git itself will send for this address from now on
      const { host, protocol } = new URL(origin);
      const fill = await sh(`printf 'protocol=${protocol.replace(':', '')}\\nhost=${host}\\n\\n' | git credential fill`, { ...env, GIT_TERMINAL_PROMPT: '0' });
      expect(fill.status).toBe(0);
      const saved = Object.fromEntries(fill.stdout.trim().split('\n').map((l) => l.split(/=(.*)/s).slice(0, 2) as [string, string]));
      expect(saved.username).toBe(user.username);
      const pat = await t.prisma.personalAccessToken.findUniqueOrThrow({ where: { tokenHash: sha256(saved.password!) } });
      expect(pat).toMatchObject({ userId: user.id, revokedAt: null });
      expect(out).not.toContain(saved.password);
      expect(readFileSync(join(home, '.git-credentials'), 'utf8')).toContain(user.username);

      // the code is spent: running the same script again explains what to do
      const second = await sh(script, env);
      expect(second.status).toBe(1);
      expect(second.stderr).toContain('Kod geçersiz');
    } finally {
      rmSync(home, { recursive: true, force: true });
    }
  });
});
