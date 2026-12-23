#!/usr/local/bin/node
import { loadConfig } from './config.mjs';
import { internalCall } from './internal-api.mjs';
import { authorizedKeysLine } from './protocol.mjs';

/**
 * tayyar-keys <fingerprint>: sshd's AuthorizedKeysCommand (ADR-013). Prints
 * the authorized_keys line for an active user's key, or nothing. Any
 * failure prints nothing, so the login is refused (fail closed).
 */
export const SERVE_COMMAND = '/usr/local/bin/tayyar-serve';

export async function main(argv = process.argv.slice(2)) {
  const fingerprint = argv[0];
  if (!fingerprint || !/^SHA256:[A-Za-z0-9+/]{43}$/.test(fingerprint)) return;
  try {
    const config = loadConfig();
    const res = await internalCall(config, `/internal/ssh/keys?fingerprint=${encodeURIComponent(fingerprint)}`);
    if (res.status !== 200) return;
    const line = authorizedKeysLine(res.body, SERVE_COMMAND);
    if (line) process.stdout.write(`${line}\n`);
  } catch {
    // Unreachable API or bad config: no keys, no login.
  }
}

if (import.meta.main) await main();
