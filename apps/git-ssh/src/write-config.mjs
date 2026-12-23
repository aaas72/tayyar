import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname } from 'node:path';
import { DEFAULT_CONFIG_PATH, validateConfig } from './config.mjs';

/**
 * Container entrypoint helper: turns the container environment into the
 * config file sshd's children read (they get no environment). Mode 0600 in
 * a tmpfs; nothing is printed.
 */
export function configFromEnv(env = process.env) {
  const token = env.GIT_SSH_INTERNAL_TOKEN_FILE ? readFileSync(env.GIT_SSH_INTERNAL_TOKEN_FILE, 'utf8').trim() : env.GIT_SSH_INTERNAL_TOKEN;
  return validateConfig({
    internalApi: env.TAYYAR_INTERNAL_API ?? 'http://api-internal:3101',
    token,
    storageRoot: env.GIT_STORAGE_ROOT ?? '/srv/git',
    gitBinary: env.GIT_BINARY ?? '/usr/bin/git',
    pushMaxBytes: Number(env.GIT_PUSH_MAX_BYTES ?? 2 * 1024 ** 3),
  });
}

if (import.meta.main) {
  try {
    const config = configFromEnv();
    mkdirSync(dirname(DEFAULT_CONFIG_PATH), { recursive: true, mode: 0o700 });
    writeFileSync(DEFAULT_CONFIG_PATH, JSON.stringify(config), { mode: 0o600 });
  } catch (error) {
    // The message names the field, never its value.
    process.stderr.write(`git-ssh: invalid configuration (${error instanceof Error ? error.message : 'unknown'})\n`);
    process.exit(1);
  }
}
