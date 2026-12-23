import { ApiClient } from './api-client.js';
import { ConfigError, loadConfig } from './config.js';
import { DockerClient } from './docker.js';
import { RUNNER_VERSION, Runner } from './runner.js';

/** One JSON line per event; never the token, env values or job output. */
function log(event: string, fields: Record<string, unknown> = {}): void {
  process.stdout.write(`${JSON.stringify({ time: new Date().toISOString(), event, ...fields })}\n`);
}

async function main(): Promise<number> {
  let config;
  try {
    config = loadConfig();
  } catch (error) {
    if (error instanceof ConfigError) {
      log('config.invalid', { error: error.message });
      return 2;
    }
    throw error;
  }
  const docker = new DockerClient(config.dockerSocket);
  await docker.ping();
  if ((await docker.ensureNetwork(config.network, config.bridge)) === 'created') log('network.created', { network: config.network, bridge: config.bridge });
  const runner = new Runner(new ApiClient(config.internalApi, config.token), docker, config, log);
  await runner.start();
  log('runner.started', { name: config.name, version: RUNNER_VERSION, maxJobs: config.maxJobs, network: config.network, proxy: Boolean(config.httpProxy) });
  await new Promise<void>((resolve) => {
    process.once('SIGTERM', resolve);
    process.once('SIGINT', resolve);
  });
  log('runner.stopping', {});
  await runner.stop();
  return 0;
}

main().then(
  (code) => process.exit(code),
  (error: unknown) => {
    log('runner.failed', { error: error instanceof Error ? error.message.slice(0, 300) : 'unknown' });
    process.exit(1);
  },
);
