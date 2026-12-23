import type { CiLease } from '@tayyar/shared';
import type { ApiClient } from './api-client.js';
import type { RunnerConfig } from './config.js';
import type { Docker } from './docker.js';
import { LABEL, runJob, type JobDeps } from './job.js';

export const RUNNER_VERSION = '0.1.0';

/**
 * The claim loop (ADR-060 §4): at most maxJobs jobs at a time; polls when
 * idle; backs off on errors. Leftover job containers (label tayyar.ci=1) are
 * removed at start: their leases have expired and the API ended them.
 */
export class Runner {
  private readonly active = new Set<Promise<unknown>>();
  private readonly shutdown = new AbortController();
  private wake: (() => void) | null = null;
  private loop: Promise<void> | null = null;

  constructor(
    private readonly api: Pick<ApiClient, 'claim'> & JobDeps['api'],
    private readonly docker: Docker,
    private readonly config: RunnerConfig,
    private readonly log: (event: string, fields: Record<string, unknown>) => void,
  ) {}

  async start(): Promise<void> {
    for (const id of await this.docker.listByLabel(LABEL)) {
      await this.docker.remove(id).catch(() => {});
      this.log('cleanup.removed', { container: id.slice(0, 12) });
    }
    this.loop = this.run();
  }

  async stop(): Promise<void> {
    this.shutdown.abort();
    this.wake?.();
    await this.loop;
    await Promise.allSettled([...this.active]);
  }

  private async run(): Promise<void> {
    let backoff = 0;
    while (!this.shutdown.signal.aborted) {
      if (this.active.size >= this.config.maxJobs) {
        await Promise.race([...this.active, this.sleep(this.config.pollMs)]);
        continue;
      }
      let lease: CiLease | null;
      try {
        lease = await this.api.claim({ name: this.config.name, version: RUNNER_VERSION, maxJobs: this.config.maxJobs });
        backoff = 0;
      } catch (error) {
        backoff = Math.min(backoff ? backoff * 2 : 1000, 60_000);
        this.log('claim.failed', { error: error instanceof Error ? error.message.slice(0, 200) : 'unknown', retryMs: backoff });
        await this.sleep(backoff);
        continue;
      }
      if (!lease) {
        await this.sleep(this.config.pollMs);
        continue;
      }
      this.log('job.started', { job: lease.id, run: lease.run.number, repository: lease.run.repository, name: lease.name, image: lease.image });
      const job = runJob(lease, { api: this.api, docker: this.docker, config: this.config, shutdown: this.shutdown.signal, log: this.log }).catch((error: unknown) =>
        this.log('job.report_failed', { job: lease.id, error: error instanceof Error ? error.message.slice(0, 200) : 'unknown' }),
      );
      this.active.add(job);
      void job.finally(() => this.active.delete(job));
    }
  }

  private sleep(ms: number): Promise<void> {
    return new Promise((resolve) => {
      const timer = setTimeout(done, ms);
      function done() {
        clearTimeout(timer);
        resolve();
      }
      this.wake = done;
    });
  }
}
