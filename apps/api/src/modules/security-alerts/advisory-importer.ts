import { Injectable, Logger } from '@nestjs/common';
import { normalizePackageName, severityOf, type Ecosystem, type OsvEvent, type OsvRange } from '@tayyar/shared';
import { ADVISORY_LOCKS } from '../../core/locks/advisory-locks.js';
import { serverText, type ServerText, type TextParams } from '../../core/i18n/server-text.js';
import { PrismaService, type Db } from '../../core/prisma/prisma.service.js';
import { Prisma } from '../../generated/prisma/client.js';
import { AuditService, type AuditActor } from '../audit/audit.service.js';
import { readZip, ZipError } from './zip-reader.js';

export type AdvisorySourceKind = 'online' | 'upload' | 'cli';

/**
 * A refused archive (no content in it): `text` is a code the web words in
 * the viewer's language (ADR-084); the message is English, for the CLI and
 * the logs.
 */
export class AdvisoryImportError extends Error {
  readonly text: ServerText;
  constructor(code: string, message: string, params?: TextParams) {
    super(message);
    this.name = 'AdvisoryImportError';
    this.text = serverText(code, params);
  }

  static busy(): AdvisoryImportError {
    return new AdvisoryImportError('advisory_busy', 'Another import is running; try again shortly.');
  }
}

const ZIP_ERRORS: Record<ZipError['reason'], string> = {
  not_zip: 'The file is not a ZIP archive.',
  corrupt: 'The archive is corrupt or incomplete.',
  too_large: 'The archive exceeds the allowed size (compression ratio or total size).',
  too_many_entries: 'The archive has too many files.',
  unsupported: 'The archive is in an unsupported format (encrypted or another compression).',
};

const BATCH = 1_000;
const MAX_VERSIONS = 10_000;
const MAX_EVENTS = 1_000;

interface AdvisoryRow {
  ecosystem: Ecosystem;
  id: string;
  aliases: string[];
  summary: string;
  severity: string;
  malicious: boolean;
  publishedAt: Date | null;
  modifiedAt: Date;
}
interface PackageRow {
  ecosystem: Ecosystem;
  advisoryId: string;
  name: string;
  ranges: OsvRange[];
  versions: string[];
}

const str = (v: unknown, max: number): string | null => (typeof v === 'string' && v.length > 0 && v.length <= max ? v : null);
const date = (v: unknown): Date | null => {
  if (typeof v !== 'string') return null;
  const d = new Date(v);
  return Number.isNaN(d.getTime()) ? null : d;
};

/**
 * One OSV record to rows (ADR-074 §1): only this ecosystem's packages, only
 * SEMVER/ECOSYSTEM ranges; null when it does not apply (withdrawn, no
 * package here, malformed).
 */
export function osvRows(ecosystem: Ecosystem, raw: unknown): { advisory: AdvisoryRow; packages: PackageRow[] } | null {
  if (typeof raw !== 'object' || raw === null) return null;
  const osv = raw as Record<string, unknown>;
  const id = str(osv.id, 200);
  if (!id || osv.withdrawn !== undefined) return null;
  const packages: PackageRow[] = [];
  for (const a of Array.isArray(osv.affected) ? osv.affected : []) {
    if (typeof a !== 'object' || a === null) continue;
    const affected = a as Record<string, unknown>;
    const pkg = affected.package as Record<string, unknown> | undefined;
    const name = str(pkg?.name, 214);
    if (!name || pkg?.ecosystem !== ecosystem) continue;
    const ranges: OsvRange[] = [];
    for (const r of Array.isArray(affected.ranges) ? affected.ranges : []) {
      const range = r as { type?: unknown; events?: unknown };
      if ((range.type !== 'SEMVER' && range.type !== 'ECOSYSTEM') || !Array.isArray(range.events)) continue;
      const events = range.events
        .slice(0, MAX_EVENTS)
        .map((e: unknown): OsvEvent | null => {
          if (typeof e !== 'object' || e === null) return null;
          const ev = e as Record<string, unknown>;
          for (const key of ['introduced', 'fixed', 'last_affected', 'limit'] as const) {
            const v = str(ev[key], 128);
            if (v) return { [key]: v } as OsvEvent;
          }
          return null;
        })
        .filter((e): e is OsvEvent => e !== null);
      if (events.length > 0) ranges.push({ type: range.type, events });
    }
    const versions = (Array.isArray(affected.versions) ? affected.versions : []).filter((v): v is string => typeof v === 'string' && v.length <= 128).slice(0, MAX_VERSIONS);
    if (ranges.length === 0 && versions.length === 0) continue;
    packages.push({ ecosystem, advisoryId: id, name: normalizePackageName(ecosystem, name), ranges, versions });
  }
  if (packages.length === 0) return null;
  const summary = (str(osv.summary, 100_000) ?? str(osv.details, 100_000)?.split('\n')[0] ?? '').slice(0, 500);
  const aliases = (Array.isArray(osv.aliases) ? osv.aliases : []).filter((v): v is string => typeof v === 'string' && v.length <= 200).slice(0, 20);
  const published = date(osv.published);
  return {
    advisory: {
      ecosystem,
      id,
      aliases,
      summary,
      severity: severityOf({ id, severity: Array.isArray(osv.severity) ? (osv.severity as { type: string; score: string }[]) : [], database_specific: (osv.database_specific ?? {}) as { severity?: unknown } }),
      malicious: id.startsWith('MAL-'),
      publishedAt: published,
      modifiedAt: date(osv.modified) ?? published ?? new Date(0),
    },
    packages,
  };
}

/**
 * Imports an OSV archive of one ecosystem (ADR-074 §2): read entry by
 * entry, written in batches inside one transaction that first removes the
 * ecosystem's advisories; anything wrong rolls back and the old data stays.
 */
@Injectable()
export class AdvisoryImporter {
  private readonly logger = new Logger('Advisories');
  private busy = false;

  constructor(
    private readonly prisma: PrismaService,
    private readonly audit: AuditService,
  ) {}

  get running(): boolean {
    return this.busy;
  }

  async importArchive(
    ecosystem: Ecosystem,
    path: string,
    by: { source: AdvisorySourceKind; actor: AuditActor; userId: string | null; etag?: string | null; lastModified?: string | null },
  ): Promise<{ advisories: number; skipped: number }> {
    if (this.busy) throw AdvisoryImportError.busy();
    this.busy = true;
    const attemptAt = new Date();
    try {
      const result = await this.prisma.$transaction(
        async (tx) => {
          const [lock] = await tx.$queryRaw<{ ok: boolean }[]>`SELECT pg_try_advisory_xact_lock(${ADVISORY_LOCKS.advisoryImport}) AS ok`;
          if (!lock?.ok) throw AdvisoryImportError.busy();
          await tx.securityAdvisory.deleteMany({ where: { ecosystem } });
          let advisories: AdvisoryRow[] = [];
          let packages: PackageRow[] = [];
          let count = 0;
          let skipped = 0;
          // One JSON parameter per table and batch: Prisma's createMany kept about 1 GB of heap
          // over the npm archive (233 000 records) until the transaction ended; this stays flat.
          const flush = async () => {
            if (advisories.length > 0) {
              const rows = JSON.stringify(advisories.map((a) => ({ ...a, publishedAt: a.publishedAt?.toISOString() ?? null, modifiedAt: a.modifiedAt.toISOString() })));
              await tx.$executeRaw`
                INSERT INTO security_advisories (ecosystem, id, aliases, summary, severity, malicious, published_at, modified_at)
                SELECT r.ecosystem, r.id, r.aliases, r.summary, r.severity, r.malicious, r."publishedAt", r."modifiedAt"
                FROM jsonb_to_recordset(${rows}::jsonb) AS r(ecosystem text, id text, aliases text[], summary text, severity text, malicious boolean, "publishedAt" timestamptz, "modifiedAt" timestamptz)
                ON CONFLICT DO NOTHING`;
            }
            if (packages.length > 0) {
              const rows = JSON.stringify(packages);
              await tx.$executeRaw`
                INSERT INTO security_advisory_packages (ecosystem, advisory_id, name, ranges, versions)
                SELECT r.ecosystem, r."advisoryId", r.name, r.ranges, r.versions
                FROM jsonb_to_recordset(${rows}::jsonb) AS r(ecosystem text, "advisoryId" text, name text, ranges jsonb, versions text[])`;
            }
            advisories = [];
            packages = [];
          };
          const seen = new Set<string>();
          for await (const entry of readZip(path)) {
            if (!entry.name.endsWith('.json')) continue;
            if (entry.data === null) {
              skipped++;
              continue;
            }
            let rows: ReturnType<typeof osvRows>;
            try {
              rows = osvRows(ecosystem, JSON.parse(entry.data.toString('utf8')));
            } catch {
              skipped++;
              continue;
            }
            if (!rows || seen.has(rows.advisory.id)) continue;
            seen.add(rows.advisory.id);
            advisories.push(rows.advisory);
            packages.push(...rows.packages);
            count++;
            if (advisories.length >= BATCH) await flush();
          }
          await flush();
          // an archive of another ecosystem, or an empty one, would silently drop the data
          if (count === 0) throw new AdvisoryImportError('advisory_no_records', `The archive has no ${ecosystem} advisories; check the ecosystem and the file.`, { ecosystem });
          await tx.advisorySource.update({
            where: { ecosystem },
            data: { source: by.source, importedAt: new Date(), importedById: by.userId, advisoryCount: count, lastAttemptAt: attemptAt, lastError: null, lastErrorParams: Prisma.DbNull, etag: by.etag ?? null, lastModified: by.lastModified ?? null },
          });
          await this.audit.record(tx, { action: 'security_advisories.imported', actor: by.actor, metadata: { ecosystem, source: by.source, advisories: count, skipped } });
          return { advisories: count, skipped };
        },
        { timeout: 30 * 60_000, maxWait: 10_000 },
      );
      this.logger.log(`imported ecosystem=${ecosystem} source=${by.source} advisories=${result.advisories} skipped=${result.skipped}`);
      return result;
    } catch (error) {
      const refused =
        error instanceof ZipError
          ? new AdvisoryImportError(`advisory_zip_${error.reason}`, ZIP_ERRORS[error.reason])
          : error instanceof AdvisoryImportError
            ? error
            : new AdvisoryImportError('advisory_unexpected', 'An unexpected error occurred during the import.');
      await this.recordFailure(this.prisma, ecosystem, attemptAt, refused.text);
      if (!(error instanceof ZipError || error instanceof AdvisoryImportError)) this.logger.error(`advisory import failed: ${(error as Error).name}`);
      throw refused;
    } finally {
      this.busy = false;
    }
  }

  async recordFailure(db: Db, ecosystem: Ecosystem, at: Date, error: ServerText): Promise<void> {
    await db.advisorySource.update({ where: { ecosystem }, data: { lastAttemptAt: at, lastError: error.code, lastErrorParams: error.params ?? Prisma.DbNull } });
  }
}
