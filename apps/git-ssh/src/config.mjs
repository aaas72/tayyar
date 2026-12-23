import { readFileSync } from 'node:fs';

/**
 * Settings of tayyar-keys and tayyar-serve. sshd starts both with a clean
 * environment, so they read a file the container entrypoint wrote
 * (write-config.mjs). TAYYAR_SSH_CONFIG names another file (tests only; sshd
 * never passes it: PermitUserEnvironment no, AcceptEnv GIT_PROTOCOL only).
 *
 * @typedef {{ internalApi: string, token: string, storageRoot: string, gitBinary: string, pushMaxBytes: number }} SshConfig
 */
export const DEFAULT_CONFIG_PATH = '/run/tayyar-ssh/config.json';

/** @returns {SshConfig} */
export function loadConfig(path = process.env.TAYYAR_SSH_CONFIG || DEFAULT_CONFIG_PATH) {
  const raw = JSON.parse(readFileSync(path, 'utf8'));
  return validateConfig(raw);
}

/**
 * @param {unknown} raw
 * @returns {SshConfig}
 */
export function validateConfig(raw) {
  const c = /** @type {Record<string, unknown>} */ (raw ?? {});
  const absolute = (/** @type {unknown} */ v) => typeof v === 'string' && /^\/(?!.*(?:^|\/)\.\.(?:\/|$))\S*$/.test(v);
  if (typeof c.internalApi !== 'string' || !/^http:\/\/[A-Za-z0-9.\-[\]:]+$/.test(c.internalApi)) throw new Error('config: internalApi');
  if (typeof c.token !== 'string' || c.token.length < 32) throw new Error('config: token');
  if (!absolute(c.storageRoot)) throw new Error('config: storageRoot');
  if (!absolute(c.gitBinary)) throw new Error('config: gitBinary');
  if (typeof c.pushMaxBytes !== 'number' || !Number.isInteger(c.pushMaxBytes) || c.pushMaxBytes < 1024) throw new Error('config: pushMaxBytes');
  return {
    internalApi: c.internalApi,
    token: c.token,
    storageRoot: /** @type {string} */ (c.storageRoot).replace(/\/+$/, ''),
    gitBinary: /** @type {string} */ (c.gitBinary),
    pushMaxBytes: c.pushMaxBytes,
  };
}
