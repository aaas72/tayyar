import { join } from 'node:path';

/**
 * Pure helpers of tayyar-serve (GIT_ENGINE §8.2), kept apart for tests.
 * @typedef {'upload-pack' | 'receive-pack'} Service
 */

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;

/** @param {unknown} value */
export const isKeyId = (value) => typeof value === 'string' && UUID.test(value);

/**
 * SSH_ORIGINAL_COMMAND → service and path, or null. Only what Git clients
 * send: `git-upload-pack '<path>'` / `git-receive-pack '<path>'` (also the
 * `git upload-pack` spelling), one single-quoted argument without quotes or
 * backslashes inside. Never handed to a shell. `git-upload-archive` is not
 * served (ADR-033).
 *
 * @param {string | undefined} command
 * @returns {{ service: Service, path: string } | null}
 */
export function parseCommand(command) {
  if (typeof command !== 'string' || command.length > 1024) return null;
  const match = /^git[- ](upload-pack|receive-pack) '([^'\\\0\n\r]+)'$/.exec(command);
  if (!match) return null;
  return { service: /** @type {Service} */ (match[1]), path: /** @type {string} */ (match[2]) };
}

/**
 * The API answers with a path relative to the storage root; anything else
 * is refused, so not even the API can point git elsewhere.
 *
 * @param {string} storageRoot
 * @param {unknown} relative
 */
export function repositoryDir(storageRoot, relative) {
  if (typeof relative !== 'string' || !/^repositories\/[0-9a-f]{2}\/[0-9a-f]{2}\/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\.git$/.test(relative)) {
    return null;
  }
  return join(storageRoot, relative);
}

/**
 * argv for git: the same hardening as the API's GitRunner, platform hooks and
 * the push limit for receive-pack (ADR-040 §7); no detached auto maintenance
 * after a push (ADR-076: the orphan would be left as a zombie).
 *
 * @param {Service} service
 * @param {string} gitDir
 * @param {{ storageRoot: string, pushMaxBytes: number }} config
 */
export function gitArgs(service, gitDir, config) {
  const args = ['-c', 'core.fsmonitor=false', '-c', 'protocol.allow=never', '-c', 'core.sshCommand=false', '-c', 'uploadpack.allowAnySHA1InWant=false'];
  if (service === 'receive-pack') {
    args.push('-c', `core.hooksPath=${join(config.storageRoot, 'hooks')}`, '-c', `receive.maxInputSize=${config.pushMaxBytes}`, '-c', 'receive.autogc=false');
  }
  args.push(service, gitDir);
  return args;
}

/**
 * Environment built from scratch (GIT_ENGINE §4.2 rule 4); GIT_PROTOCOL only
 * as `version=2` and only for upload-pack; the hook context for pushes.
 *
 * @param {Service} service
 * @param {{ storageRoot: string, internalApi: string }} config
 * @param {{ gitProtocol?: string, hookToken?: string }} extra
 * @returns {Record<string, string>}
 */
export function gitEnv(service, config, extra) {
  /** @type {Record<string, string>} */
  const env = {
    PATH: '/usr/bin:/bin',
    HOME: join(config.storageRoot, 'home'),
    LC_ALL: 'C',
    GIT_CONFIG_NOSYSTEM: '1',
    GIT_CONFIG_GLOBAL: '/dev/null',
    GIT_TERMINAL_PROMPT: '0',
    GIT_NO_REPLACE_OBJECTS: '1',
    GIT_ATTR_NOSYSTEM: '1',
  };
  if (service === 'upload-pack' && extra.gitProtocol === 'version=2') env.GIT_PROTOCOL = 'version=2';
  if (service === 'receive-pack' && extra.hookToken) {
    env.TAYYAR_HOOK_TOKEN = extra.hookToken;
    env.TAYYAR_INTERNAL_API = config.internalApi;
  }
  return env;
}

/** First field of SSH_CONNECTION ("client-ip client-port server-ip server-port"), if it is an IP. */
export function clientIp(/** @type {string | undefined} */ sshConnection) {
  const ip = sshConnection?.split(' ')[0];
  return ip && /^[0-9a-fA-F.:]{2,45}$/.test(ip) ? ip : null;
}

/**
 * One authorized_keys line (ADR-013): no forwarding, no pty, the forced
 * command with the key id. Null if the API's answer does not look right.
 *
 * @param {unknown} answer
 * @param {string} serveCommand
 */
export function authorizedKeysLine(answer, serveCommand) {
  const a = /** @type {{ keyId?: unknown, publicKey?: unknown }} */ (answer ?? {});
  if (!isKeyId(a.keyId)) return null;
  if (typeof a.publicKey !== 'string' || !/^[a-z0-9@.-]+ [A-Za-z0-9+/]+={0,2}$/.test(a.publicKey)) return null;
  return `restrict,command="${serveCommand} ${a.keyId}" ${a.publicKey}`;
}
