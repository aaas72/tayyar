import { readFileSync } from 'node:fs';
import { hostname } from 'node:os';
import { CiRunnerNameSchema } from '@tayyar/shared';

/** Runner settings (ADR-060 §4, §6). Read once at start; invalid settings stop the process. */
export interface RunnerConfig {
  /** the API's internal listener, e.g. http://api-internal:3101 */
  internalApi: string;
  token: string;
  name: string;
  maxJobs: number;
  dockerSocket: string;
  /** the Docker network jobs join (compose: ci-jobs, bridge tayyar-ci) */
  network: string;
  /** Linux bridge name when the runner creates the network (firewall rules match it) */
  bridge: string;
  httpProxy: string | null;
  noProxy: string;
  pollMs: number;
  memoryBytes: number;
  nanoCpus: number;
  pidsLimit: number;
  /** most a job may write to its container (workspace, /tmp, caches) before it is stopped */
  diskBytes: number;
  /** Docker runtime for job containers (e.g. runsc for gVisor); null = the daemon default */
  runtime: string | null;
}

export class ConfigError extends Error {}

type Env = Record<string, string | undefined>;

function int(env: Env, key: string, fallback: number, min: number, max: number): number {
  const raw = env[key];
  if (raw === undefined || raw === '') return fallback;
  const n = Number(raw);
  if (!Number.isInteger(n) || n < min || n > max) throw new ConfigError(`${key} must be an integer in ${min}..${max}`);
  return n;
}

export function loadConfig(env: Env = process.env, readFile: (path: string) => string = (p) => readFileSync(p, 'utf8')): RunnerConfig {
  const internalApi = env.TAYYAR_INTERNAL_API ?? '';
  if (!/^http:\/\/[A-Za-z0-9.\-[\]:]+$/.test(internalApi)) throw new ConfigError('TAYYAR_INTERNAL_API must be http://host:port');
  // The token, from the variable or (Docker secrets) a file; never printed.
  const token = (env.CI_RUNNER_TOKEN_FILE ? readFile(env.CI_RUNNER_TOKEN_FILE) : (env.CI_RUNNER_TOKEN ?? '')).trim();
  if (token.length < 32 || token.length > 512) throw new ConfigError('CI_RUNNER_TOKEN must be 32..512 characters');
  const name = env.CI_RUNNER_NAME || hostname().replace(/[^A-Za-z0-9._-]/g, '-').slice(0, 64);
  if (!CiRunnerNameSchema.safeParse(name).success) throw new ConfigError('CI_RUNNER_NAME must match [A-Za-z0-9._-]{1,64}');
  const dockerSocket = env.DOCKER_SOCKET || '/var/run/docker.sock';
  if (!dockerSocket.startsWith('/')) throw new ConfigError('DOCKER_SOCKET must be an absolute path');
  const network = env.CI_JOB_NETWORK || 'tayyar-ci-jobs';
  if (!/^[A-Za-z0-9][A-Za-z0-9_.-]{0,63}$/.test(network)) throw new ConfigError('CI_JOB_NETWORK is not a network name');
  const bridge = env.CI_JOB_BRIDGE || 'tayyar-ci';
  if (!/^[a-z][a-z0-9-]{0,14}$/.test(bridge)) throw new ConfigError('CI_JOB_BRIDGE is not a bridge name (15 characters at most)');
  const httpProxy = env.CI_HTTP_PROXY || null;
  if (httpProxy !== null && !/^https?:\/\/\S+$/.test(httpProxy)) throw new ConfigError('CI_HTTP_PROXY must be an http(s) URL');
  const runtime = env.CI_JOB_RUNTIME || null;
  if (runtime !== null && !/^[a-z0-9][a-z0-9_.-]{0,31}$/.test(runtime)) throw new ConfigError('CI_JOB_RUNTIME is not a runtime name');
  return {
    internalApi,
    token,
    name,
    maxJobs: int(env, 'CI_RUNNER_MAX_JOBS', 2, 1, 64),
    dockerSocket,
    network,
    bridge,
    httpProxy,
    noProxy: env.CI_NO_PROXY ?? '',
    pollMs: int(env, 'CI_RUNNER_POLL_SECONDS', 5, 1, 300) * 1000,
    memoryBytes: int(env, 'CI_JOB_MEMORY_MB', 4096, 256, 65536) * 1024 * 1024,
    nanoCpus: int(env, 'CI_JOB_CPUS', 2, 1, 64) * 1e9,
    pidsLimit: int(env, 'CI_JOB_PIDS', 1024, 64, 32768),
    diskBytes: int(env, 'CI_JOB_DISK_MB', 10240, 512, 1048576) * 1024 * 1024,
    runtime,
  };
}
