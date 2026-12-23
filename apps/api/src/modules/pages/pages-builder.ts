import { rm } from 'node:fs/promises';
import { Inject, Injectable } from '@nestjs/common';
import { PAGES_MAX_FILE_BYTES, type Locale } from '@tayyar/shared';
import { APP_CONFIG } from '../../core/config/config.module.js';
import { serverText, type ServerText } from '../../core/i18n/server-text.js';
import type { AppConfig } from '../../core/config/env.js';
import { GitOutputTooLargeError, GitTimeoutError } from '../git/git.errors.js';
import { GitReader } from '../git/git-reader.js';
import { GitRunner } from '../git/git-runner.js';
import { localizedFinding } from '../secret-scan/secret-rules.js';
import { findEnvFiles, scanBuildForSecrets } from './pages-secret-check.js';
import { PagesStorage } from './pages-storage.js';
import { extractTar, TarExtractError, type TarOptions } from './tar-extract.js';

/** A failure is a code the web words (ADR-084); its values never hold file content. */
export type BuildOutcome = { ok: true; files: number; bytes: number } | { ok: false; error: ServerText };

const ARCHIVE_TIMEOUT_MS = 120_000;
const mb = (n: number) => `${Math.round(n / (1024 * 1024))} MB`;

/**
 * Turns a source into the files of a build (ADR-066 §6): a branch folder
 * through `git archive` of its tree, or a CI output tar. Both go through
 * the same strict tar reader, the `.env` and secret checks, then an atomic
 * move into place. A failed build leaves nothing behind and never touches
 * the build that is live.
 */
@Injectable()
export class PagesBuilder {
  constructor(
    private readonly runner: GitRunner,
    private readonly reader: GitReader,
    private readonly storage: PagesStorage,
    @Inject(APP_CONFIG) private readonly config: AppConfig,
  ) {}

  get limits(): Pick<TarOptions, 'maxBytes' | 'maxFiles' | 'maxFileBytes'> {
    return { maxBytes: this.config.PAGES_MAX_SITE_BYTES, maxFiles: this.config.PAGES_MAX_FILES, maxFileBytes: PAGES_MAX_FILE_BYTES };
  }

  /** Largest tar accepted for the limits: data, one header per entry, padding and slack. */
  get maxTarBytes(): number {
    return this.config.PAGES_MAX_SITE_BYTES + this.config.PAGES_MAX_FILES * 1536 + 1024 * 1024;
  }

  async fromBranch(gitDir: string, ids: { siteId: string; buildId: string }, sha: string, folder: string): Promise<BuildOutcome> {
    const entry = await this.reader.entryAt(gitDir, sha, folder);
    if (!entry || entry.kind !== 'tree') {
      return { ok: false, error: folder ? serverText('pages_folder_missing', { folder }) : serverText('pages_commit_unreadable') };
    }
    const tar = this.storage.tmpPath('.tar');
    try {
      try {
        await this.runner.archive({
          gitDir,
          args: ['--format=tar', '--end-of-options', entry.oid],
          outputPath: tar,
          maxBytes: this.maxTarBytes,
          timeoutMs: ARCHIVE_TIMEOUT_MS,
        });
      } catch (error) {
        if (error instanceof GitOutputTooLargeError) return { ok: false, error: serverText('pages_site_too_large', { max: mb(this.config.PAGES_MAX_SITE_BYTES) }) };
        if (error instanceof GitTimeoutError) return { ok: false, error: serverText('pages_extract_timeout') };
        throw error;
      }
      return await this.extract(tar, ids, { links: 'skip' });
    } finally {
      await rm(tar, { force: true });
    }
  }

  /** A CI output (Docker archive of the job's folder: entries start with the folder's name). */
  async fromTar(tar: string, ids: { siteId: string; buildId: string }): Promise<BuildOutcome> {
    return this.extract(tar, ids, { links: 'refuse', stripComponents: 1 });
  }

  private async extract(tar: string, ids: { siteId: string; buildId: string }, opts: Pick<TarOptions, 'links' | 'stripComponents'>): Promise<BuildOutcome> {
    const work = await this.storage.tmpDir();
    let done = false;
    try {
      let result;
      try {
        result = await extractTar(tar, work, { ...this.limits, ...opts });
      } catch (error) {
        if (error instanceof TarExtractError) return { ok: false, error: error.text };
        throw error;
      }
      if (result.files === 0) return { ok: false, error: serverText('pages_empty') };
      const envFiles = await findEnvFiles(work);
      if (envFiles.length > 0) return { ok: false, error: serverText('pages_env_file', { files: envFiles.slice(0, 3).join(', ').slice(0, 400) }) };
      const secrets = await scanBuildForSecrets(work);
      if (secrets.length > 0) {
        // the rule names in both languages: the web shows the viewer's
        const list = (locale: Locale) =>
          secrets
            .map((s) => {
              const f = localizedFinding(s, locale);
              return `${s.path} (${f.label}: ${f.preview})`;
            })
            .join('; ')
            .slice(0, 454);
        return { ok: false, error: serverText('pages_secrets', { list: list('tr'), listEn: list('en') }) };
      }
      await this.storage.publish(work, ids.siteId, ids.buildId);
      done = true;
      return { ok: true, files: result.files, bytes: result.bytes };
    } finally {
      if (!done) await rm(work, { recursive: true, force: true });
    }
  }
}
