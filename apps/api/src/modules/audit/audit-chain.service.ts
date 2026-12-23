import { appendFile, readFile } from 'node:fs/promises';
import { Inject, Injectable, Logger } from '@nestjs/common';
import { APP_CONFIG } from '../../core/config/config.module.js';
import type { AppConfig } from '../../core/config/env.js';
import { PrismaService } from '../../core/prisma/prisma.service.js';
import type { Prisma } from '../../generated/prisma/client.js';
import { AuditService, type AuditActor } from './audit.service.js';

/** Rows sealed per call of audit_seal(); a run calls it until a batch comes back short. */
export const SEAL_BATCH = 5_000;
/** A run stops after this many batches; the next run continues. */
export const MAX_SEAL_BATCHES = 20;

export interface SealResult {
  sealed: number;
  lastSeq: string | null;
}

export interface AnchorFinding {
  seq: string;
  problem: 'missing' | 'mismatch';
}

export interface VerifyResult {
  ok: boolean;
  checked: number;
  lastSeq: string | null;
  firstBadSeq: string | null;
  reason: string | null;
  /** unsealed rows below the newest sealed one */
  late: number;
  anchors: { configured: boolean; checked: number; findings: AnchorFinding[]; unreadable: boolean };
}

interface AnchorLine {
  seq: string;
  hash: string;
  at: string;
}

/**
 * Audit hash chain (ADR-049): the database computes and writes the hashes
 * (audit_seal, SECURITY DEFINER); this service triggers it, appends the
 * newest hash to the anchor file and verifies chain and anchors.
 */
@Injectable()
export class AuditChainService {
  private readonly logger = new Logger('AuditChain');

  constructor(
    private readonly prisma: PrismaService,
    private readonly audit: AuditService,
    @Inject(APP_CONFIG) private readonly config: AppConfig,
  ) {}

  /**
   * Seals the records that are final (ADR-049 §3: up to the horizon the
   * previous call recorded, once every transaction open then has ended).
   */
  async seal(): Promise<SealResult> {
    let total = 0;
    let last: { seq: bigint; hash: Buffer } | null = null;
    for (let i = 0; i < MAX_SEAL_BATCHES; i++) {
      const [row] = await this.prisma.$queryRaw<{ sealed: number; last_seq: bigint | null; last_hash: Uint8Array | null }[]>`
        SELECT sealed, last_seq, last_hash FROM audit_seal(${SEAL_BATCH}::int)`;
      if (!row) break;
      total += row.sealed;
      if (row.sealed > 0 && row.last_seq !== null && row.last_hash) last = { seq: row.last_seq, hash: Buffer.from(row.last_hash) };
      if (row.sealed < SEAL_BATCH) break;
    }
    if (last) await this.appendAnchor(last.seq, last.hash);
    return { sealed: total, lastSeq: last ? last.seq.toString() : null };
  }

  /** Recomputes the chain, compares the anchors, records the run and an audit event. */
  async verify(actor: AuditActor, triggeredById: string | null = null): Promise<VerifyResult> {
    const run = await this.prisma.maintenanceRun.create({ data: { kind: 'audit_verify', status: 'RUNNING', triggeredById } });
    try {
      const [row] = await this.prisma.$queryRaw<
        { checked: bigint; last_seq: bigint | null; first_bad_seq: bigint | null; reason: string | null; late: bigint }[]
      >`SELECT checked, last_seq, first_bad_seq, reason, late FROM audit_verify()`;
      const anchors = await this.checkAnchors();
      const result: VerifyResult = {
        ok: !row!.first_bad_seq && Number(row!.late) === 0 && anchors.findings.length === 0 && !anchors.unreadable,
        checked: Number(row!.checked),
        lastSeq: row!.last_seq?.toString() ?? null,
        firstBadSeq: row!.first_bad_seq?.toString() ?? null,
        reason: row!.reason,
        late: Number(row!.late),
        anchors,
      };
      await this.prisma.$transaction(async (tx) => {
        await tx.maintenanceRun.update({
          where: { id: run.id },
          data: { status: result.ok ? 'SUCCEEDED' : 'FAILED', finishedAt: new Date(), summary: JSON.parse(JSON.stringify({ ...result, anchors: { ...anchors, findings: anchors.findings.slice(0, 100) } })) as Prisma.InputJsonObject },
        });
        await this.audit.record(tx, {
          action: 'audit.verified',
          actor,
          metadata: { ok: result.ok, checked: result.checked, firstBadSeq: result.firstBadSeq ?? '', late: result.late, anchorFindings: anchors.findings.length },
        });
      });
      if (!result.ok) this.logger.warn(`audit chain verification failed (first bad seq ${result.firstBadSeq ?? '-'}, late ${result.late}, anchor findings ${anchors.findings.length})`);
      return result;
    } catch (error) {
      await this.prisma.maintenanceRun.update({ where: { id: run.id }, data: { status: 'FAILED', finishedAt: new Date(), summary: { error: (error as Error).name } } });
      throw error;
    }
  }

  /** Newest seal, rows waiting, and the last verification (admin panel). */
  async status() {
    const [sealed, unsealed, lastVerify] = await Promise.all([
      this.prisma.auditLog.findFirst({ where: { chainHash: { not: null } }, orderBy: { seq: 'desc' }, select: { seq: true, sealedAt: true } }),
      this.prisma.auditLog.count({ where: { chainHash: null } }),
      this.prisma.maintenanceRun.findFirst({ where: { kind: 'audit_verify', status: { not: 'RUNNING' } }, orderBy: { startedAt: 'desc' } }),
    ]);
    return {
      lastSealedSeq: sealed?.seq.toString() ?? null,
      lastSealedAt: sealed?.sealedAt?.toISOString() ?? null,
      unsealed,
      anchorFileConfigured: Boolean(this.config.AUDIT_ANCHOR_FILE),
      lastVerification: lastVerify
        ? { at: (lastVerify.finishedAt ?? lastVerify.startedAt).toISOString(), ok: lastVerify.status === 'SUCCEEDED', summary: lastVerify.summary }
        : null,
    };
  }

  private async appendAnchor(seq: bigint, hash: Buffer): Promise<void> {
    const file = this.config.AUDIT_ANCHOR_FILE;
    if (!file) return;
    const line: AnchorLine = { seq: seq.toString(), hash: hash.toString('hex'), at: new Date().toISOString() };
    try {
      await appendFile(file, `${JSON.stringify(line)}\n`, { mode: 0o640 });
    } catch (error) {
      // The seal itself is in the database; a missing anchor shows up in verification.
      this.logger.error(`audit anchor could not be written: ${(error as NodeJS.ErrnoException).code ?? (error as Error).name}`);
    }
  }

  /** Every anchor line must match the stored hash of its row (ADR-049 §5). */
  private async checkAnchors(): Promise<VerifyResult['anchors']> {
    const file = this.config.AUDIT_ANCHOR_FILE;
    if (!file) return { configured: false, checked: 0, findings: [], unreadable: false };
    let text: string;
    try {
      text = await readFile(file, 'utf8');
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === 'ENOENT') return { configured: true, checked: 0, findings: [], unreadable: false };
      return { configured: true, checked: 0, findings: [], unreadable: true };
    }
    const lines: AnchorLine[] = [];
    for (const raw of text.split('\n')) {
      if (!raw.trim()) continue;
      try {
        const parsed = JSON.parse(raw) as AnchorLine;
        if (/^\d+$/.test(parsed.seq) && /^[0-9a-f]{64}$/.test(parsed.hash)) lines.push(parsed);
        else return { configured: true, checked: 0, findings: [], unreadable: true };
      } catch {
        return { configured: true, checked: 0, findings: [], unreadable: true };
      }
    }
    const findings: AnchorFinding[] = [];
    for (let i = 0; i < lines.length; i += 1_000) {
      const chunk = lines.slice(i, i + 1_000);
      const rows = await this.prisma.auditLog.findMany({ where: { seq: { in: chunk.map((l) => BigInt(l.seq)) } }, select: { seq: true, chainHash: true } });
      const stored = new Map(rows.map((r) => [r.seq.toString(), r.chainHash ? Buffer.from(r.chainHash).toString('hex') : null]));
      for (const l of chunk) {
        if (!stored.has(l.seq)) findings.push({ seq: l.seq, problem: 'missing' });
        else if (stored.get(l.seq) !== l.hash) findings.push({ seq: l.seq, problem: 'mismatch' });
      }
    }
    return { configured: true, checked: lines.length, findings, unreadable: false };
  }
}
