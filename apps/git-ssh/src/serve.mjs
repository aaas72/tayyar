#!/usr/local/bin/node
import { spawn } from 'node:child_process';
import { loadConfig } from './config.mjs';
import { internalCall } from './internal-api.mjs';
import { clientIp, gitArgs, gitEnv, isKeyId, parseCommand, repositoryDir } from './protocol.mjs';

/**
 * tayyar-serve <keyId>: the forced command of every key (GIT_ENGINE §8.2).
 * 1. SSH_ORIGINAL_COMMAND is parsed, never given to a shell.
 * 2. The internal API decides and returns the repository path and, for a
 *    push, a hook token.
 * 3. git upload-pack / receive-pack runs without a shell, with a clean
 *    environment, on that path only; stdio is the SSH channel.
 * The only file here that starts processes (scripts/check-forbidden-apis.mjs).
 */

/** @param {string} message */
function refuse(message) {
  process.stderr.write(`Tayyar: ${message}\n`);
  process.exitCode = 1;
}

export async function main(argv = process.argv.slice(2), env = process.env) {
  const keyId = argv[0];
  if (!isKeyId(keyId)) return refuse('access denied.');
  const command = parseCommand(env.SSH_ORIGINAL_COMMAND);
  if (!command) {
    return refuse(
      env.SSH_ORIGINAL_COMMAND
        ? 'only git clone, fetch and push are supported over SSH.'
        : 'you have authenticated successfully, but interactive shells are not available.',
    );
  }

  let config;
  try {
    config = loadConfig();
  } catch {
    return refuse('the SSH service is misconfigured.');
  }
  let answer;
  try {
    const res = await internalCall(config, '/internal/ssh/authorize', {
      method: 'POST',
      body: { keyId, service: `git-${command.service}`, path: command.path, clientIp: clientIp(env.SSH_CONNECTION) },
    });
    if (res.status !== 200) return refuse('the platform is temporarily unavailable, please try again.');
    answer = /** @type {{ allowed?: unknown, message?: unknown, repositoryPath?: unknown, hookToken?: unknown }} */ (res.body ?? {});
  } catch {
    return refuse('the platform is temporarily unavailable, please try again.');
  }
  if (answer.allowed !== true) return refuse(typeof answer.message === 'string' ? answer.message : 'access denied.');
  const gitDir = repositoryDir(config.storageRoot, answer.repositoryPath);
  if (!gitDir) return refuse('access denied.');

  const child = spawn(config.gitBinary, gitArgs(command.service, gitDir, config), {
    shell: false,
    cwd: '/',
    env: gitEnv(command.service, config, {
      gitProtocol: env.GIT_PROTOCOL,
      hookToken: typeof answer.hookToken === 'string' ? answer.hookToken : '',
    }),
    stdio: 'inherit',
  });
  for (const signal of /** @type {const} */ (['SIGTERM', 'SIGHUP', 'SIGINT'])) {
    process.on(signal, () => child.kill(signal));
  }
  const code = await new Promise((resolve) => {
    child.on('error', () => resolve(1));
    child.on('close', (status) => resolve(status ?? 1));
  });
  process.exitCode = /** @type {number} */ (code);
}

if (import.meta.main) await main();
