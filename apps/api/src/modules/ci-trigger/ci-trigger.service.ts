import { Inject, Injectable } from '@nestjs/common';
import { CI_CONFIG_MAX_BYTES, CI_CONFIG_PATH, ciTriggerMatches, matchesImagePattern, type CiConfig, type CiTrigger, type Locale } from '@tayyar/shared';
import { CLOCK, type Clock } from '../../core/clock/clock.js';
import { APP_CONFIG } from '../../core/config/config.module.js';
import type { AppConfig } from '../../core/config/env.js';
import { localeOr, serverText, type ServerText } from '../../core/i18n/server-text.js';
import type { Db } from '../../core/prisma/prisma.service.js';
import { GitReader } from '../git/git-reader.js';
import { CiNotifier } from './ci-notifier.js';
import { parseCiConfig } from './ci-config.js';

export interface CiRepositoryContext {
  repositoryId: string;
  /** namespace/slug, for links */
  fullName: string;
  gitDir: string;
}

interface Trigger {
  sha: string;
  /** the branch the commit is on (for a pull request: its source) */
  branch: string;
  event: 'PUSH' | 'PULL_REQUEST' | 'RERUN';
  /** what the configuration's branch patterns are matched against */
  trigger: CiTrigger;
  matchBranch: string;
  pullRequestId: string | null;
  triggeredById: string;
  rerunOfId?: string;
}

/** Context of the single status a run without jobs (a configuration error) leaves. */
export const CI_CONFIG_CONTEXT = 'ci';
export const ciContext = (job: string): string => `ci/${job}`;
export const ciRunPath = (fullName: string, number: number): string => `/${fullName}/ci/runs/${number}`;

/**
 * Commit status descriptions CI writes when it creates or cancels runs, in
 * the language of the person whose push or action caused them (ADR-084).
 */
export const CI_TRIGGER_TEXTS: Record<Locale, { configError: string; queued: string; superseded: string; step: string }> = {
  tr: { configError: 'CI yapılandırması hatalı', queued: 'Sırada', superseded: 'İptal edildi: dala yeni commit geldi', step: 'adım' },
  en: { configError: 'CI configuration is invalid', queued: 'Queued', superseded: 'Cancelled: a newer commit came to the branch', step: 'step' },
};

type Loaded = { config: CiConfig; error: null } | { config: null; error: ServerText };

/**
 * Creates CI runs (ADR-060 §3) inside the caller's transaction, so a push or
 * pull request that rolls back leaves no run behind. One run per commit;
 * the configuration is read from the commit itself. Below ref updates and
 * pull requests: depends only on Git, the database and the notification
 * writer.
 */
@Injectable()
export class CiTriggerService {
  constructor(
    private readonly reader: GitReader,
    private readonly notifier: CiNotifier,
    @Inject(CLOCK) private readonly clock: Clock,
    @Inject(APP_CONFIG) private readonly appConfig: AppConfig,
  ) {}

  /** A branch was created or moved to `sha`. */
  async pushed(tx: Db, repo: CiRepositoryContext, branch: string, sha: string, actorId: string): Promise<number | null> {
    return this.trigger(tx, repo, { sha, branch, event: 'PUSH', trigger: 'push', matchBranch: branch, pullRequestId: null, triggeredById: actorId });
  }

  /** A pull request was opened, reopened or its source moved. */
  async pullRequest(
    tx: Db,
    repo: CiRepositoryContext,
    pr: { id: string; sourceBranch: string; targetBranch: string; headSha: string },
    actorId: string,
  ): Promise<number | null> {
    return this.trigger(tx, repo, {
      sha: pr.headSha,
      branch: pr.sourceBranch,
      event: 'PULL_REQUEST',
      trigger: 'pull_request',
      matchBranch: pr.targetBranch,
      pullRequestId: pr.id,
      triggeredById: actorId,
    });
  }

  /**
   * A new run for the commit of `run` (ADR-060 §1 "yeniden çalıştırma"),
   * with the configuration as it is in that commit.
   */
  async rerun(
    tx: Db,
    repo: CiRepositoryContext,
    run: { id: string; sha: string; branch: string; pullRequestId: string | null },
    actorId: string,
  ): Promise<number> {
    const loaded: Loaded = (await this.load(tx, repo.gitDir, run.sha)) ?? { config: null, error: serverText('ci_config_missing', { path: CI_CONFIG_PATH }) };
    await this.cancelQueued(tx, repo, run.branch, await this.localeOf(tx, actorId));
    return this.create(tx, repo, { sha: run.sha, branch: run.branch, event: 'RERUN', trigger: 'push', matchBranch: run.branch, pullRequestId: run.pullRequestId, triggeredById: actorId, rerunOfId: run.id }, loaded);
  }

  private async trigger(tx: Db, repo: CiRepositoryContext, t: Trigger): Promise<number | null> {
    const existing = await tx.ciRun.findFirst({ where: { repositoryId: repo.repositoryId, sha: t.sha }, select: { id: true } });
    if (existing) return null;
    const loaded = await this.load(tx, repo.gitDir, t.sha);
    if (!loaded) return null;
    if (loaded.config && !ciTriggerMatches(loaded.config, t.trigger, t.matchBranch)) return null;
    await this.cancelQueued(tx, repo, t.branch, await this.localeOf(tx, t.triggeredById));
    return this.create(tx, repo, t, loaded);
  }

  private async localeOf(tx: Db, userId: string): Promise<Locale> {
    const user = await tx.user.findUnique({ where: { id: userId }, select: { locale: true } });
    return localeOr(user?.locale, this.appConfig.TAYYAR_DEFAULT_LOCALE);
  }

  /** null: no `.tayyar/ci.yml` in the commit, so no CI. */
  private async load(tx: Db, gitDir: string, sha: string): Promise<Loaded | null> {
    const entry = await this.reader.entryAt(gitDir, sha, CI_CONFIG_PATH);
    if (!entry) return null;
    if (entry.kind !== 'blob') return { config: null, error: serverText('ci_config_not_file', { path: CI_CONFIG_PATH }) };
    if ((entry.size ?? 0) > CI_CONFIG_MAX_BYTES) return { config: null, error: serverText('ci_config_too_large', { kb: CI_CONFIG_MAX_BYTES / 1024 }) };
    const parsed = parseCiConfig(await this.reader.readBlob(gitDir, entry.oid, CI_CONFIG_MAX_BYTES));
    if (!parsed.ok) return { config: null, error: parsed.error };
    const refused = await this.refusedImage(tx, parsed.config);
    return refused ? { config: null, error: refused } : { config: parsed.config, error: null };
  }

  /** Only images on the ADMIN's allow list run (ADR-060 §7). */
  private async refusedImage(tx: Db, config: CiConfig): Promise<ServerText | null> {
    const patterns = (await tx.ciAllowedImage.findMany({ select: { pattern: true }, orderBy: { pattern: 'asc' } })).map((r) => r.pattern);
    for (const job of config.jobs) {
      if (patterns.some((p) => matchesImagePattern(p, job.image))) continue;
      // allowed: '' when the list is empty
      return serverText('ci_config_image_refused', { job: job.name, image: job.image, allowed: patterns.slice(0, 10).join(', ') });
    }
    return null;
  }

  /** A newer commit on the branch makes its waiting runs pointless (§3); running ones go on. */
  private async cancelQueued(tx: Db, repo: CiRepositoryContext, branch: string, locale: Locale): Promise<void> {
    const queued = await tx.ciRun.findMany({
      where: { repositoryId: repo.repositoryId, branch, state: 'QUEUED' },
      select: { id: true, sha: true, jobs: { select: { id: true, name: true } } },
    });
    if (queued.length === 0) return;
    const now = this.clock.now();
    for (const run of queued) {
      await tx.ciRun.update({ where: { id: run.id }, data: { state: 'CANCELLED', finishedAt: now } });
      await tx.ciJob.updateMany({ where: { runId: run.id, state: 'QUEUED' }, data: { state: 'CANCELLED', finishedAt: now } });
      await tx.ciStep.updateMany({ where: { job: { runId: run.id }, state: 'QUEUED' }, data: { state: 'SKIPPED' } });
      await tx.commitStatus.createMany({
        data: run.jobs.map((j) => ({ repositoryId: repo.repositoryId, sha: run.sha, context: ciContext(j.name), state: 'ERROR' as const, description: CI_TRIGGER_TEXTS[locale].superseded, ciJobId: j.id })),
      });
    }
  }

  private async create(tx: Db, repo: CiRepositoryContext, t: Trigger, loaded: Loaded): Promise<number> {
    const texts = CI_TRIGGER_TEXTS[await this.localeOf(tx, t.triggeredById)];
    const [{ number }] = await tx.$queryRaw<{ number: number }[]>`
      UPDATE repositories SET next_ci_run_number = next_ci_run_number + 1
      WHERE id = ${repo.repositoryId}::uuid RETURNING next_ci_run_number - 1 AS number`;
    const now = this.clock.now();
    const targetUrl = ciRunPath(repo.fullName, number);
    const title = await this.reader
      .commitSummary(repo.gitDir, t.sha)
      .then((c) => c.subject.slice(0, 200))
      .catch(() => '');
    const run = await tx.ciRun.create({
      data: {
        repositoryId: repo.repositoryId,
        number,
        sha: t.sha,
        branch: t.branch,
        title,
        event: t.event,
        pullRequestId: t.pullRequestId,
        triggeredById: t.triggeredById,
        rerunOfId: t.rerunOfId ?? null,
        state: loaded.config ? 'QUEUED' : 'FAILURE',
        configError: loaded.error?.code ?? null,
        configErrorParams: loaded.error?.params,
        createdAt: now,
        finishedAt: loaded.config ? null : now,
      },
    });
    if (!loaded.config) {
      await tx.commitStatus.create({
        data: { repositoryId: repo.repositoryId, sha: t.sha, context: CI_CONFIG_CONTEXT, state: 'ERROR', description: texts.configError, targetUrl },
      });
      await this.notifier.runFinished(tx, run.id, 'FAILURE');
      return number;
    }
    for (const [position, job] of loaded.config.jobs.entries()) {
      const created = await tx.ciJob.create({
        data: {
          runId: run.id,
          name: job.name,
          position,
          image: job.image,
          env: job.env,
          timeoutMinutes: job.timeoutMinutes,
          pagesPath: job.pagesPath,
          createdAt: now,
          steps: { create: job.steps.map((s, index) => ({ index, name: s.name ?? stepName(s.run, texts.step), script: s.run })) },
        },
      });
      await tx.commitStatus.create({
        data: { repositoryId: repo.repositoryId, sha: t.sha, context: ciContext(job.name), state: 'PENDING', description: texts.queued, targetUrl, ciJobId: created.id, createdAt: now },
      });
    }
    return number;
  }
}

/** A step without a name is shown by the first line of its script. */
export function stepName(script: string, fallback = CI_TRIGGER_TEXTS.tr.step): string {
  const line = script.split('\n').map((l) => l.trim()).find((l) => l.length > 0) ?? fallback;
  return line.length > 100 ? `${line.slice(0, 99)}…` : line;
}
