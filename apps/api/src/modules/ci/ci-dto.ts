import type { CiJob, CiRun, CiRunSummary, CiStateName, CiStep, CommitStatus } from '@tayyar/shared';
import { textParams, type TextParams } from '../../core/i18n/server-text.js';
import type { Prisma } from '../../generated/prisma/client.js';
import { USER_REF } from '../issues/issue-support.js';

export const RUN_SUMMARY = {
  pullRequest: { select: { number: true } },
  triggeredBy: USER_REF,
} as const;
export type RunSummaryRow = Prisma.CiRunGetPayload<{ include: typeof RUN_SUMMARY }>;

const iso = (d: Date | null): string | null => d?.toISOString() ?? null;
export const ciState = (s: string): CiStateName => s.toLowerCase() as CiStateName;

export function runSummary(row: RunSummaryRow): CiRunSummary {
  return {
    number: row.number,
    sha: row.sha,
    branch: row.branch,
    title: row.title,
    event: row.event.toLowerCase() as CiRunSummary['event'],
    pullRequest: row.pullRequest?.number ?? null,
    state: ciState(row.state),
    triggeredBy: row.triggeredBy,
    createdAt: row.createdAt.toISOString(),
    startedAt: iso(row.startedAt),
    finishedAt: iso(row.finishedAt),
  };
}

export function step(row: Prisma.CiStepGetPayload<object>): CiStep {
  return {
    index: row.index,
    name: row.name,
    script: row.script,
    state: ciState(row.state),
    exitCode: row.exitCode,
    startedAt: iso(row.startedAt),
    finishedAt: iso(row.finishedAt),
  };
}

type JobRow = Prisma.CiJobGetPayload<{ include: { steps: true } }> & { pagesBuilds?: { state: string; error: string | null; errorParams: Prisma.JsonValue }[] };

/** A job with the values of its Pages error code (ADR-084); the web words the code. */
export type CiJobDto = Omit<CiJob, 'pages'> & { pages: (NonNullable<CiJob['pages']> & { errorParams: TextParams | null }) | null };

/** A run with the values of its configuration error code (ADR-084). */
export type CiRunDto = Omit<CiRun, 'jobs'> & { configErrorParams: TextParams | null; jobs: CiJobDto[] };

export function job(row: JobRow): CiJobDto {
  const pages = row.pagesBuilds?.[0];
  return {
    id: row.id,
    name: row.name,
    image: row.image,
    state: ciState(row.state),
    timeoutMinutes: row.timeoutMinutes,
    error: row.error,
    cancelRequested: row.cancelRequested,
    logTruncated: row.logTruncated,
    startedAt: iso(row.startedAt),
    finishedAt: iso(row.finishedAt),
    steps: row.steps.map(step),
    pages: pages ? { state: pages.state.toLowerCase() as NonNullable<CiJob['pages']>['state'], error: pages.error, errorParams: textParams(pages.errorParams) } : null,
  };
}

export function commitStatus(row: Prisma.CommitStatusGetPayload<object>): CommitStatus {
  return {
    context: row.context,
    state: row.state.toLowerCase() as CommitStatus['state'],
    description: row.description,
    targetUrl: row.targetUrl,
    createdAt: row.createdAt.toISOString(),
  };
}
