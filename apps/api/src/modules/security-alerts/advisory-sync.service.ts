import { createWriteStream } from 'node:fs';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Readable, Transform } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import type { ReadableStream as WebReadableStream } from 'node:stream/web';
import { Inject, Injectable, Logger, type OnApplicationBootstrap } from '@nestjs/common';
import { SchedulerRegistry } from '@nestjs/schedule';
import { ADVISORY_STALE_DAYS, ECOSYSTEMS, type AdvisoryStatus, type Ecosystem } from '@tayyar/shared';
import { APP_CONFIG } from '../../core/config/config.module.js';
import type { AppConfig } from '../../core/config/env.js';
import { serverText, textParams, type TextParams } from '../../core/i18n/server-text.js';
import { PrismaService } from '../../core/prisma/prisma.service.js';
import { Prisma } from '../../generated/prisma/client.js';
import type { AuditActor } from '../audit/audit.service.js';
import { AdvisoryImporter, AdvisoryImportError, type AdvisorySourceKind } from './advisory-importer.js';
import { DependencyAlertsService } from './dependency-alerts.service.js';

/** The status with the values of each source's error code (ADR-084); the web words the code. */
export type AdvisoryStatusDto = Omit<AdvisoryStatus, 'sources'> & { sources: (AdvisoryStatus['sources'][number] & { lastErrorParams: TextParams | null })[] };

/** Checked hourly; downloaded when the last attempt is a day old (ADR-074 §2). */
const CHECK_EVERY_MS = 60 * 60_000;
const SYNC_EVERY_MS = 24 * 60 * 60_000;
/** Largest archive downloaded (npm was ~224 MB in 2026-12). */
const DOWNLOAD_MAX_BYTES = 2 * 1024 * 1024 * 1024;
const DOWNLOAD_TIMEOUT_MS = 30 * 60_000;

export interface ImportRequest {
  source: AdvisorySourceKind;
  actor: AuditActor;
  userId: string | null;
}

/**
 * Keeps the advisory data current (ADR-074 §2, §4): the daily download when
 * ADVISORY_SYNC_ENABLED, and the imports an ADMIN starts. Imports run in the
 * background one at a time; each one is followed by matching every
 * repository's stored packages again.
 */
@Injectable()
export class AdvisorySyncService implements OnApplicationBootstrap {
  private readonly logger = new Logger('Advisories');
  private current: Promise<void> | null = null;

  constructor(
    private readonly prisma: PrismaService,
    private readonly importer: AdvisoryImporter,
    private readonly alerts: DependencyAlertsService,
    private readonly registry: SchedulerRegistry,
    @Inject(APP_CONFIG) private readonly config: AppConfig,
  ) {}

  onApplicationBootstrap(): void {
    if (!this.config.SCHEDULER_ENABLED || !this.config.ADVISORY_SYNC_ENABLED) return;
    const handle = setInterval(() => void this.dailyCheck(), CHECK_EVERY_MS);
    handle.unref();
    this.registry.addInterval('advisory-sync', handle);
    void this.dailyCheck();
  }

  get busy(): boolean {
    return this.current !== null || this.importer.running;
  }

  /** Resolves when the running import (if any) is over; for tests and the CLI. */
  async settled(): Promise<void> {
    while (this.current) await this.current;
  }

  async status(): Promise<AdvisoryStatusDto> {
    const rows = await this.prisma.advisorySource.findMany({ include: { importedBy: { select: { username: true } } }, orderBy: { ecosystem: 'asc' } });
    const staleBefore = Date.now() - ADVISORY_STALE_DAYS * 24 * 60 * 60_000;
    return {
      sources: rows.map((r) => ({
        ecosystem: r.ecosystem as Ecosystem,
        source: (r.source as AdvisorySourceKind | null) ?? null,
        importedAt: r.importedAt?.toISOString() ?? null,
        importedBy: r.importedBy?.username ?? null,
        advisoryCount: r.advisoryCount,
        lastAttemptAt: r.lastAttemptAt?.toISOString() ?? null,
        lastError: r.lastError,
        lastErrorParams: textParams(r.lastErrorParams),
        stale: !r.importedAt || r.importedAt.getTime() < staleBefore,
      })),
      online: this.config.ADVISORY_SYNC_ENABLED,
      busy: this.busy,
    };
  }

  /**
   * Starts importing an archive already on disk in the background; the file
   * is removed afterwards when `removeAfter`. Refused while another runs.
   */
  startImport(ecosystem: Ecosystem, path: string, by: ImportRequest, removeAfter: string | null): void {
    if (this.busy) throw AdvisoryImportError.busy();
    this.run(async () => {
      try {
        await this.importAndMatch(ecosystem, path, by);
      } finally {
        if (removeAfter) await rm(removeAfter, { recursive: true, force: true });
      }
    });
  }

  /** "Şimdi güncelle": downloads every ecosystem now, ignoring the daily schedule. */
  startSync(by: ImportRequest): void {
    if (!this.config.ADVISORY_SYNC_ENABLED) throw new AdvisoryImportError('advisory_sync_disabled', 'Online update is off (ADVISORY_SYNC_ENABLED).');
    if (this.busy) throw AdvisoryImportError.busy();
    this.run(() => this.syncAll(by));
  }

  /** Imports and matches in the caller's flow (the CLI). */
  async importAndMatch(ecosystem: Ecosystem, path: string, by: ImportRequest, etag?: { etag: string | null; lastModified: string | null }): Promise<{ advisories: number; repositories: number }> {
    const result = await this.importer.importArchive(ecosystem, path, { ...by, etag: etag?.etag ?? null, lastModified: etag?.lastModified ?? null });
    const repositories = await this.alerts.rematchAll(ecosystem);
    this.logger.log(`rematched ecosystem=${ecosystem} repositories=${repositories}`);
    return { advisories: result.advisories, repositories };
  }

  private run(work: () => Promise<void>): void {
    const p = work()
      .catch((error: Error) => {
        if (!(error instanceof AdvisoryImportError)) this.logger.error(`advisory work failed: ${error.name}`);
      })
      .finally(() => {
        if (this.current === p) this.current = null;
      });
    this.current = p;
  }

  private async dailyCheck(): Promise<void> {
    if (this.busy) return;
    const last = await this.prisma.advisorySource.findMany({ select: { lastAttemptAt: true } });
    const due = last.length === 0 || last.some((r) => !r.lastAttemptAt || Date.now() - r.lastAttemptAt.getTime() >= SYNC_EVERY_MS);
    if (due) this.run(() => this.syncAll({ source: 'online', actor: { type: 'SYSTEM' }, userId: null }));
  }

  /** GET only; no repository, package or user data goes out (ADR-074 §2). */
  private async syncAll(by: ImportRequest): Promise<void> {
    for (const ecosystem of ECOSYSTEMS) {
      const attemptAt = new Date();
      const dir = await mkdtemp(join(tmpdir(), 'tayyar-osv-'));
      try {
        const source = await this.prisma.advisorySource.findUniqueOrThrow({ where: { ecosystem } });
        const headers: Record<string, string> = { accept: 'application/zip' };
        if (source.source === 'online' && source.etag) headers['if-none-match'] = source.etag;
        if (source.source === 'online' && source.lastModified) headers['if-modified-since'] = source.lastModified;
        const res = await fetch(`${this.config.ADVISORY_SOURCE_URL}/${ecosystem}/all.zip`, { headers, redirect: 'follow', signal: AbortSignal.timeout(DOWNLOAD_TIMEOUT_MS) });
        if (res.status === 304) {
          await res.body?.cancel();
          await this.prisma.advisorySource.update({ where: { ecosystem }, data: { lastAttemptAt: attemptAt, lastError: null, lastErrorParams: Prisma.DbNull } });
          continue;
        }
        if (!res.ok || !res.body) {
          await res.body?.cancel();
          throw new AdvisoryImportError('advisory_download_http', `The archive could not be downloaded (HTTP ${res.status}).`, { status: res.status });
        }
        const declared = Number(res.headers.get('content-length') ?? '0');
        if (declared > DOWNLOAD_MAX_BYTES) {
          await res.body.cancel();
          throw new AdvisoryImportError('advisory_download_too_large', 'The downloaded archive exceeds the allowed size.');
        }
        const file = join(dir, 'all.zip');
        let bytes = 0;
        await pipeline(
          Readable.fromWeb(res.body as WebReadableStream<Uint8Array>),
          new Transform({
            transform(chunk: Buffer, _enc, done) {
              bytes += chunk.length;
              done(bytes > DOWNLOAD_MAX_BYTES ? new AdvisoryImportError('advisory_download_too_large', 'The downloaded archive exceeds the allowed size.') : null, chunk);
            },
          }),
          createWriteStream(file, { mode: 0o600 }),
        );
        await this.importAndMatch(ecosystem, file, by, { etag: res.headers.get('etag'), lastModified: res.headers.get('last-modified') });
      } catch (error) {
        // the importer records its own failures; download failures are recorded here
        if (!(error instanceof AdvisoryImportError) || !(await this.recorded(ecosystem, attemptAt))) {
          const text = error instanceof AdvisoryImportError ? error.text : serverText('advisory_download_failed');
          await this.importer.recordFailure(this.prisma, ecosystem, attemptAt, text);
        }
        this.logger.warn(`advisory sync of ${ecosystem} failed: ${(error as Error).name}`);
      } finally {
        await rm(dir, { recursive: true, force: true });
      }
    }
  }

  private async recorded(ecosystem: Ecosystem, since: Date): Promise<boolean> {
    const row = await this.prisma.advisorySource.findUnique({ where: { ecosystem }, select: { lastAttemptAt: true, lastError: true } });
    return !!row?.lastError && !!row.lastAttemptAt && row.lastAttemptAt >= since;
  }
}
