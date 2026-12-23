import { spawnSync } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';

/** A fresh Ed25519 key from ssh-keygen: public line and its fingerprint as ssh-keygen prints it. */
export function generateKey(dir: string, name = `k-${randomBytes(4).toString('hex')}`): { file: string; pub: string; fingerprint: string } {
  const file = join(dir, name);
  const gen = spawnSync('ssh-keygen', ['-q', '-t', 'ed25519', '-N', '', '-C', 'e2e', '-f', file], { shell: false });
  if (gen.status !== 0) throw new Error(`ssh-keygen failed: ${gen.stderr.toString()}`);
  const fingerprint = spawnSync('ssh-keygen', ['-l', '-E', 'sha256', '-f', `${file}.pub`], { shell: false }).stdout.toString().split(' ')[1]!;
  return { file, pub: readFileSync(`${file}.pub`, 'utf8').trim(), fingerprint };
}
