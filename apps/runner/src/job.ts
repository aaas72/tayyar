import { CI_HEARTBEAT_SECONDS, type CiFinishRequest, type CiLease } from '@tayyar/shared';
import { LeaseLostError, type JobApi } from './api-client.js';
import type { RunnerConfig } from './config.js';
import type { Docker } from './docker.js';
import { LogSender } from './log-sender.js';
import { runnerMessages } from './messages.js';

export const WORKSPACE = '/workspace';
export const JOB_HOME = '/home/ci';
/** Steps run as this uid and gid, never root (ADR-060 §6). */
export const JOB_USER = '1000:1000';
export const LABEL = 'tayyar.ci=1';

type StopReason = 'cancel' | 'timeout' | 'lease_lost' | 'shutdown' | 'disk';

/** CI_JOB_DISK_MB's default, for callers that do not pass one */
export const DEFAULT_JOB_DISK_BYTES = 10 * 1024 ** 3;

export interface JobDeps {
  api: JobApi;
  docker: Docker;
  config: Pick<RunnerConfig, 'network' | 'httpProxy' | 'noProxy' | 'memoryBytes' | 'nanoCpus' | 'pidsLimit'> & { runtime?: string | null; diskBytes?: number };
  /** the runner is stopping */
  shutdown?: AbortSignal;
  heartbeatMs?: number;
  /** how often the container's disk use is checked */
  diskCheckMs?: number;
  /** process log (never job output or env) */
  log?: (event: string, fields: Record<string, unknown>) => void;
}

export interface JobResult {
  /** what was reported; null when the lease was lost and nothing was */
  reported: CiFinishRequest | null;
}

/**
 * The container of a job (ADR-060 §6): throwaway, unprivileged, all
 * capabilities dropped but CHOWN/FOWNER (only the root setup step uses them
 * to hand the workspace to uid 1000; steps run as 1000 and have none),
 * no-new-privileges, limited memory, CPU and processes, only the CI network,
 * no host paths, no Docker socket, no log driver.
 */
export function containerSpec(lease: CiLease, config: JobDeps['config']): object {
  return {
    Image: lease.image,
    Entrypoint: ['tail'],
    Cmd: ['-f', '/dev/null'],
    User: '0:0',
    WorkingDir: WORKSPACE,
    Env: [],
    Labels: { 'tayyar.ci': '1', 'tayyar.ci.job': lease.id },
    NetworkDisabled: false,
    HostConfig: {
      NetworkMode: config.network,
      Memory: config.memoryBytes,
      MemorySwap: config.memoryBytes,
      NanoCpus: config.nanoCpus,
      PidsLimit: config.pidsLimit,
      CapDrop: ['ALL'],
      CapAdd: ['CHOWN', 'FOWNER'],
      SecurityOpt: ['no-new-privileges:true'],
      Privileged: false,
      Init: true,
      IpcMode: 'private',
      ShmSize: 64 * 1024 * 1024,
      Binds: [],
      Mounts: [],
      Devices: [],
      LogConfig: { Type: 'none', Config: {} },
      RestartPolicy: { Name: 'no' },
      ...(config.runtime ? { Runtime: config.runtime } : {}),
    },
  };
}

/** Step environment: the lease's env (configuration, secrets, TAYYAR_*), the proxy, HOME. */
export function jobEnv(lease: CiLease, config: JobDeps['config']): string[] {
  const proxy = config.httpProxy
    ? { HTTP_PROXY: config.httpProxy, HTTPS_PROXY: config.httpProxy, http_proxy: config.httpProxy, https_proxy: config.httpProxy, NO_PROXY: config.noProxy, no_proxy: config.noProxy }
    : {};
  return Object.entries({ ...proxy, ...lease.env, HOME: JOB_HOME }).map(([k, v]) => `${k}=${v}`);
}

const platform = (text: string) => `\u001b[36m[Tayyar]\u001b[0m ${text}`;

/**
 * Runs one leased job to the end: image, container, source, the steps in
 * order (stop at the first failure), heartbeats (cancellation), the
 * timeout, and cleanup. Reports the result unless the lease was lost.
 */
export async function runJob(lease: CiLease, deps: JobDeps): Promise<JobResult> {
  const { api, docker, config } = deps;
  const log = deps.log ?? (() => {});
  const m = runnerMessages(lease.locale);
  const logs = new LogSender((seq, step, content) => api.log(lease.id, lease.leaseToken, seq, step, content));
  let container: string | null = null;
  let stopped: StopReason | null = null;
  const stop = (reason: StopReason) => {
    if (stopped) return;
    stopped = reason;
    log('job.stop', { job: lease.id, reason });
    if (container) void docker.kill(container).catch(() => {});
  };
  const onShutdown = () => stop('shutdown');
  deps.shutdown?.addEventListener('abort', onShutdown);
  if (deps.shutdown?.aborted) stopped = 'shutdown';
  const beat = setInterval(() => {
    api.heartbeat(lease.id, lease.leaseToken).then(
      (cancel) => cancel && stop('cancel'),
      (error: unknown) => error instanceof LeaseLostError && stop('lease_lost'),
    );
  }, deps.heartbeatMs ?? CI_HEARTBEAT_SECONDS * 1000);
  const timeout = setTimeout(() => stop('timeout'), lease.timeoutMinutes * 60_000);
  // Docker cannot cap a container's writable layer on every filesystem, and it shares the
  // disk with the database and the repositories: a job that fills it would stop everyone.
  const diskLimit = config.diskBytes ?? DEFAULT_JOB_DISK_BYTES;
  const disk = setInterval(() => {
    if (!container || stopped) return;
    docker.diskUsage(container).then(
      (used) => used !== null && used > diskLimit && stop('disk'),
      () => {},
    );
  }, deps.diskCheckMs ?? 15_000);

  let outcome: CiFinishRequest;
  try {
    outcome = await steps();
  } catch (error) {
    if (error instanceof LeaseLostError) stopped = 'lease_lost';
    const message = error instanceof Error ? error.message : String(error);
    log('job.error', { job: lease.id, error: message.slice(0, 200) });
    logs.setStep(null);
    logs.line(platform(m.error(message.slice(0, 300))));
    outcome = { state: 'ERROR', error: m.runnerError(message).slice(0, 500) };
  } finally {
    clearInterval(beat);
    clearInterval(disk);
    clearTimeout(timeout);
    deps.shutdown?.removeEventListener('abort', onShutdown);
  }
  if (stopped) outcome = stoppedOutcome(stopped, outcome);
  try {
    await logs.close();
  } catch (error) {
    if (error instanceof LeaseLostError) stopped = 'lease_lost';
  }
  if (container) await docker.remove(container).catch((e: Error) => log('job.cleanup_failed', { job: lease.id, error: e.message.slice(0, 200) }));
  if (stopped === 'lease_lost') return { reported: null };
  try {
    await api.finish(lease.id, lease.leaseToken, outcome);
  } catch (error) {
    if (error instanceof LeaseLostError) return { reported: null };
    throw error;
  }
  log('job.finished', { job: lease.id, state: outcome.state });
  return { reported: outcome };

  function stoppedOutcome(reason: StopReason, fallback: CiFinishRequest): CiFinishRequest {
    switch (reason) {
      case 'cancel':
        return { state: 'CANCELLED' };
      case 'timeout':
        return { state: 'ERROR', error: m.timeout(lease.timeoutMinutes) };
      case 'shutdown':
        return { state: 'ERROR', error: m.shutdown };
      case 'disk':
        return { state: 'ERROR', error: m.disk(Math.round(diskLimit / 1024 ** 3)) };
      default:
        return fallback;
    }
  }

  async function steps(): Promise<CiFinishRequest> {
    logs.line(platform(m.image(lease.image)));
    if (!(await docker.imageExists(lease.image))) {
      logs.line(platform(m.pulling));
      try {
        await docker.pull(lease.image);
      } catch (error) {
        const message = error instanceof Error ? error.message : String(error);
        logs.line(platform(m.pullFailedLine(message.slice(0, 300))));
        return { state: 'ERROR', error: m.pullFailed(lease.image) };
      }
    }
    if (stopped) return { state: 'CANCELLED' };
    container = await docker.create(`tayyar-ci-${lease.id}`, containerSpec(lease, config));
    await docker.start(container);
    const root = async (cmd: string[]) => {
      const code = await docker.exec(container!, { cmd, user: '0:0' }, (text) => logs.write(text));
      if (code !== 0) throw new Error(m.setupFailed(cmd[0] ?? '', code));
    };
    await root(['mkdir', '-p', WORKSPACE, JOB_HOME]);
    await docker.putArchive(container, WORKSPACE, await api.source(lease.id, lease.leaseToken));
    await root(['chown', '-R', JOB_USER, WORKSPACE, JOB_HOME]);
    logs.line(platform(m.sourceReady(lease.run.sha.slice(0, 12), lease.run.branch)));

    const env = jobEnv(lease, config);
    for (const step of lease.steps) {
      if (stopped) break;
      await api.step(lease.id, lease.leaseToken, step.index, { state: 'RUNNING' });
      logs.setStep(step.index);
      for (const line of step.script.split('\n').filter((l) => l.trim())) logs.line(`\u001b[2m$ ${line}\u001b[0m`);
      const code = await docker.exec(container, { cmd: ['/bin/sh', '-e', '-c', step.script], user: JOB_USER, env, workdir: WORKSPACE }, (text) => logs.write(text));
      if (stopped) break;
      if (code !== 0) {
        logs.line(platform(m.stepExited(code)));
        await api.step(lease.id, lease.leaseToken, step.index, { state: 'FAILURE', exitCode: code });
        logs.setStep(null);
        return { state: 'FAILURE' };
      }
      await api.step(lease.id, lease.leaseToken, step.index, { state: 'SUCCESS', exitCode: 0 });
    }
    logs.setStep(null);
    if (lease.pagesPath !== null && !stopped) await publishPages(container, lease.pagesPath);
    return { state: 'SUCCESS' };
  }

  /** ADR-066 §6: the job's folder goes to Pages; its fate is a log line, never the job's result. */
  async function publishPages(id: string, path: string): Promise<void> {
    const shown = path || '/';
    logs.line(platform(m.pagesUploading(shown)));
    try {
      const tar = await docker.getArchive(id, path ? `${WORKSPACE}/${path}` : WORKSPACE);
      const result = await api.pages(lease.id, lease.leaseToken, tar);
      if (result.state === 'ready') logs.line(platform(m.pagesReady));
      else if (result.state === 'failed') logs.line(platform(m.pagesRejected(result.error ?? '')));
      else logs.line(platform(m.pagesSkipped));
    } catch (error) {
      if (error instanceof LeaseLostError) throw error;
      const message = error instanceof Error ? error.message : String(error);
      logs.line(platform(m.pagesFailed(message.slice(0, 300))));
    }
  }
}
