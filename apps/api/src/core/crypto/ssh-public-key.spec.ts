import { spawnSync } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { parseSshPublicKey, SshKeyError } from './ssh-public-key.js';

const str = (b: Buffer | string) => {
  const data = typeof b === 'string' ? Buffer.from(b, 'latin1') : b;
  const len = Buffer.alloc(4);
  len.writeUInt32BE(data.length);
  return Buffer.concat([len, data]);
};
const line = (type: string, ...fields: Buffer[]) => `${type} ${Buffer.concat(fields).toString('base64')}`;
const problem = (input: string) => {
  try {
    parseSshPublicKey(input);
  } catch (error) {
    if (error instanceof SshKeyError) return error.problem;
    throw error;
  }
  return null;
};

describe('parseSshPublicKey', () => {
  let dir: string;
  beforeAll(() => {
    dir = mkdtempSync(join(tmpdir(), 'tayyar-sshkey-'));
  });
  afterAll(() => rmSync(dir, { recursive: true, force: true }));

  it.each([
    ['ed25519', [], null],
    ['ecdsa', ['-b', '256'], 256],
    ['ecdsa', ['-b', '384'], 384],
    ['ecdsa', ['-b', '521'], 521],
    ['rsa', ['-b', '3072'], 3072],
  ] as const)('accepts an ssh-keygen %s key and computes the same fingerprint (%j)', (type, extra, bits) => {
    const file = join(dir, `${type}-${extra.join('')}`);
    const gen = spawnSync('ssh-keygen', ['-q', '-t', type, ...extra, '-N', '', '-C', 'ayşe@laptop', '-f', file], { shell: false });
    expect(gen.status).toBe(0);
    const text = readFileSync(`${file}.pub`, 'utf8');
    const parsed = parseSshPublicKey(text);
    const expected = spawnSync('ssh-keygen', ['-l', '-E', 'sha256', '-f', `${file}.pub`], { shell: false }).stdout.toString().split(' ')[1];
    expect(parsed.fingerprint).toBe(expected);
    expect(parsed.bits).toBe(bits);
    expect(parsed.comment).toBe('ayşe@laptop');
    expect(parsed.publicKey).toBe(text.trim().split(' ').slice(0, 2).join(' '));
  });

  it('accepts security-key (sk-) keys', () => {
    const ed = line('sk-ssh-ed25519@openssh.com', str('sk-ssh-ed25519@openssh.com'), str(randomBytes(32)), str('ssh:'));
    expect(parseSshPublicKey(ed)).toMatchObject({ type: 'sk-ssh-ed25519@openssh.com', bits: null });
    const point = Buffer.concat([Buffer.from([4]), randomBytes(64)]);
    const ec = line('sk-ecdsa-sha2-nistp256@openssh.com', str('sk-ecdsa-sha2-nistp256@openssh.com'), str('nistp256'), str(point), str('ssh:'));
    expect(parseSshPublicKey(ec)).toMatchObject({ bits: 256 });
  });

  it('refuses RSA keys under 2048 bits', () => {
    const modulus = Buffer.concat([Buffer.from([0x00, 0xc0]), randomBytes(127)]);
    expect(problem(line('ssh-rsa', str('ssh-rsa'), str(Buffer.from([1, 0, 1])), str(modulus)))).toBe('rsa_too_short');
  });

  it.each([
    ['DSA', () => line('ssh-dss', str('ssh-dss'), str(randomBytes(20))), 'unsupported_type'],
    ['an unknown type', () => line('ssh-foo', str('ssh-foo')), 'unsupported_type'],
    ['a private key', () => '-----BEGIN OPENSSH PRIVATE KEY-----', 'unsupported_type'],
    ['authorized_keys options', () => `command="/bin/sh" ${line('ssh-ed25519', str('ssh-ed25519'), str(randomBytes(32)))}`, 'malformed'],
    ['a mismatching inner type', () => line('ssh-ed25519', str('ssh-rsa'), str(randomBytes(32))), 'malformed'],
    ['trailing bytes', () => line('ssh-ed25519', str('ssh-ed25519'), str(randomBytes(32)), Buffer.from([0])), 'malformed'],
    ['a short Ed25519 key', () => line('ssh-ed25519', str('ssh-ed25519'), str(randomBytes(31))), 'malformed'],
    ['a truncated length', () => `ssh-ed25519 ${Buffer.concat([str('ssh-ed25519'), Buffer.from([0, 0, 0, 99])]).toString('base64')}`, 'malformed'],
    ['a wrong curve', () => line('ecdsa-sha2-nistp256', str('ecdsa-sha2-nistp256'), str('nistp384'), str(randomBytes(65))), 'malformed'],
    ['two keys', () => `${line('ssh-ed25519', str('ssh-ed25519'), str(randomBytes(32)))}\n${line('ssh-ed25519', str('ssh-ed25519'), str(randomBytes(32)))}`, 'malformed'],
    ['bad base64', () => 'ssh-ed25519 AAAA$$$$', 'malformed'],
    ['nothing', () => '   ', 'malformed'],
    ['a huge line', () => `ssh-rsa ${'A'.repeat(20_000)}`, 'malformed'],
  ])('refuses %s', (_name, build, expected) => {
    expect(problem(build())).toBe(expected);
  });
});
