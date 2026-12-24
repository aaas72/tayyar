import type { Locale } from '@tayyar/shared';
import type { Db } from '../../core/prisma/prisma.service.js';
import type { CiState } from '../../generated/prisma/client.js';

const ACTIVE: CiState[] = ['QUEUED', 'RUNNING'];

/**
 * The state of a run from its jobs (ADR-060 §3): unfinished while a job is
 * queued or running; then failure > error > cancelled > success. Writes it
 * once; returns the final state when this call finished the run.
 */
export async function settleRun(tx: Db, runId: string, now: Date): Promise<CiState | null> {
  const run = await tx.ciRun.findUniqueOrThrow({ where: { id: runId }, select: { state: true, startedAt: true, jobs: { select: { state: true } } } });
  if (!ACTIVE.includes(run.state)) return null;
  const states = run.jobs.map((j) => j.state);
  if (states.some((s) => ACTIVE.includes(s))) return null;
  const final: CiState = states.includes('FAILURE') ? 'FAILURE' : states.includes('ERROR') ? 'ERROR' : states.includes('CANCELLED') ? 'CANCELLED' : 'SUCCESS';
  const { count } = await tx.ciRun.updateMany({ where: { id: runId, state: { in: ACTIVE } }, data: { state: final, finishedAt: now, startedAt: run.startedAt ?? now } });
  return count === 1 ? final : null;
}

/** "1 dk 4 sn", "58 sn". */
export function duration(from: Date | null, to: Date, locale: Locale = 'tr'): string {
  if (!from) return '';
  const s = Math.max(0, Math.round((to.getTime() - from.getTime()) / 1000));
  const m = Math.floor(s / 60);
  const [min, sec] = locale === 'en' ? ['m', 's'] : [' dk', ' sn'];
  return m > 0 ? `${m}${min} ${s % 60}${sec}` : `${s}${sec}`;
}
