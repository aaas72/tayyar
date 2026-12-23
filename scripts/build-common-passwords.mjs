#!/usr/bin/env node
/**
 * Builds apps/api/assets/common-passwords.txt.gz, the offline common
 * password list of the password policy (SECURITY_ARCHITECTURE §5.1, ADR-051).
 *
 *   node scripts/build-common-passwords.mjs <directory with the source files>
 *
 * Download the sources yourself (pinned commit below), then run this. The
 * script never goes online, checks each file's SHA-256 and writes the same
 * bytes for the same input: entries NFKC + lower case, 6–128 characters
 * (shorter ones break the length rule anyway), unique, sorted, gzip with no
 * timestamp. Sources: SecLists (MIT), Passwords/Common-Credentials. Entries
 * of 6–11 characters come only from the most-used list (`short: true`): all
 * three lists would add ~1.4 million of them, too many to keep in memory
 * (ADR-078).
 */
import { createHash } from 'node:crypto';
import { readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { gzipSync } from 'node:zlib';

const COMMIT = 'ceb2223e60b15733ce9c91f05338f934cc73ded2';
export const SOURCES = [
  { file: 'xato-net-10-million-passwords-1000000.txt', sha256: '424a3e03a17df0a2bc2b3ca749d81b04e79d59cb7aeec8876a5a3f308d0caf51' },
  { file: 'Pwdb_top-1000000.txt', sha256: 'e9a88f67aafe65496682dc374559ee714e978bee50314767494c3e37a18c9fc8' },
  { file: '100k-most-used-passwords-NCSC.txt', sha256: 'c2e5696882c603b76bb67a47ee970897e5a76fc4c3f5547abe3d0ca340c576e0', short: true },
].map((s) => ({ ...s, url: `https://raw.githubusercontent.com/danielmiessler/SecLists/${COMMIT}/Passwords/Common-Credentials/${s.file}` }));

export const MIN = 6;
/** Below this length only sources marked `short` are taken. */
export const LONG = 12;
export const MAX = 128;
export const normalise = (value) => value.normalize('NFKC').toLowerCase();

export function build(dir) {
  const all = new Set();
  for (const source of SOURCES) {
    const bytes = readFileSync(join(dir, source.file));
    const sha = createHash('sha256').update(bytes).digest('hex');
    if (sha !== source.sha256) throw new Error(`${source.file}: SHA-256 ${sha}, expected ${source.sha256} (download ${source.url})`);
    for (const line of bytes.toString('utf8').split(/\r?\n/)) {
      const p = normalise(line);
      const length = [...p].length;
      if (length >= (source.short ? MIN : LONG) && length <= MAX && !p.includes('\n')) all.add(p);
    }
  }
  const sorted = [...all].sort();
  return { count: sorted.length, gz: gzipSync(Buffer.from(`${sorted.join('\n')}\n`), { level: 9 }) };
}

if (import.meta.url === `file://${process.argv[1]}`) {
  const dir = process.argv[2];
  if (!dir) {
    console.error('usage: node scripts/build-common-passwords.mjs <directory with the source files>');
    for (const s of SOURCES) console.error(`  ${s.url}`);
    process.exit(2);
  }
  const { count, gz } = build(dir);
  const target = new URL('../apps/api/assets/common-passwords.txt.gz', import.meta.url);
  writeFileSync(target, gz);
  console.log(`${count} passwords, ${gz.length} bytes, sha256 ${createHash('sha256').update(gz).digest('hex')}`);
}
