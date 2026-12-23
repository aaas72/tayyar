import { ConfigError, loadConfig } from './config.js';

const TOKEN = 't'.repeat(40);
const base = { TAYYAR_INTERNAL_API: 'http://api-internal:3101', CI_RUNNER_TOKEN: TOKEN, CI_RUNNER_NAME: 'runner-1' };

describe('runner config', () => {
  it('has safe defaults', () => {
    expect(loadConfig(base)).toEqual({
      internalApi: 'http://api-internal:3101',
      token: TOKEN,
      name: 'runner-1',
      maxJobs: 2,
      dockerSocket: '/var/run/docker.sock',
      network: 'tayyar-ci-jobs',
      bridge: 'tayyar-ci',
      httpProxy: null,
      noProxy: '',
      pollMs: 5000,
      memoryBytes: 4096 * 1024 * 1024,
      nanoCpus: 2e9,
      pidsLimit: 1024,
      diskBytes: 10240 * 1024 * 1024,
      runtime: null,
    });
  });

  it('reads the token from a file (Docker secret)', () => {
    const c = loadConfig({ ...base, CI_RUNNER_TOKEN: undefined, CI_RUNNER_TOKEN_FILE: '/run/secrets/ci_runner_token' }, (p) => (p === '/run/secrets/ci_runner_token' ? `${TOKEN}\n` : ''));
    expect(c.token).toBe(TOKEN);
  });

  it.each([
    [{ TAYYAR_INTERNAL_API: 'https://x' }, /TAYYAR_INTERNAL_API/],
    [{ TAYYAR_INTERNAL_API: 'http://a:1/path' }, /TAYYAR_INTERNAL_API/],
    [{ CI_RUNNER_TOKEN: 'short' }, /CI_RUNNER_TOKEN/],
    [{ CI_RUNNER_NAME: 'bad name' }, /CI_RUNNER_NAME/],
    [{ CI_RUNNER_MAX_JOBS: '0' }, /CI_RUNNER_MAX_JOBS/],
    [{ CI_JOB_MEMORY_MB: 'lots' }, /CI_JOB_MEMORY_MB/],
    [{ CI_HTTP_PROXY: 'proxy:3128' }, /CI_HTTP_PROXY/],
    [{ CI_JOB_NETWORK: 'a b' }, /CI_JOB_NETWORK/],
    [{ DOCKER_SOCKET: 'docker.sock' }, /DOCKER_SOCKET/],
    [{ CI_JOB_RUNTIME: 'run sc' }, /CI_JOB_RUNTIME/],
    [{ CI_JOB_BRIDGE: 'a-very-long-bridge-name' }, /CI_JOB_BRIDGE/],
  ])('refuses %j', (extra, message) => {
    expect(() => loadConfig({ ...base, ...extra })).toThrow(ConfigError);
    expect(() => loadConfig({ ...base, ...extra })).toThrow(message);
  });

  it('error messages never contain the token', () => {
    try {
      loadConfig({ ...base, CI_RUNNER_TOKEN: 'secret-but-short' });
    } catch (error) {
      expect(String(error)).not.toContain('secret-but-short');
    }
  });
});
