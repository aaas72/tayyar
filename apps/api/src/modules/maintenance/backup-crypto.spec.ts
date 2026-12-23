import { randomBytes } from 'node:crypto';
import { Readable } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import { backupKeys, BACKUP_MAGIC, CHUNK_SIZE, DecryptStream, EncryptStream, HashStream, signManifest, verifyManifest } from './backup-crypto.js';

const key = backupKeys(Buffer.alloc(32, 9));
const other = backupKeys(Buffer.alloc(32, 8));

async function collect(stream: NodeJS.ReadableStream): Promise<Buffer> {
  const parts: Buffer[] = [];
  for await (const c of stream) parts.push(c as Buffer);
  return Buffer.concat(parts);
}
const encrypt = async (plain: Buffer, label = 'db', k = key.enc) => collect(Readable.from([plain]).pipe(new EncryptStream(k, label)));
const decrypt = async (data: Buffer, label = 'db', k = key.enc) => {
  const out: Buffer[] = [];
  const sink = new HashStream();
  sink.on('data', (c: Buffer) => out.push(c));
  await pipeline(Readable.from([data]), new DecryptStream(k, label), sink);
  return Buffer.concat(out);
};

/** Splits an encrypted file into its chunks (after the magic). */
function chunks(data: Buffer): Buffer[] {
  const list: Buffer[] = [];
  let at = BACKUP_MAGIC.length;
  while (at < data.length) {
    const len = data.readUInt32BE(at + 1);
    list.push(data.subarray(at, at + 17 + len + 16));
    at += 17 + len + 16;
  }
  return list;
}

describe('backup encryption (ADR-050 §4)', () => {
  it('round-trips empty, small, exactly one chunk and several chunks', async () => {
    for (const size of [0, 1, CHUNK_SIZE, CHUNK_SIZE + 1, 2.5 * CHUNK_SIZE]) {
      const plain = randomBytes(size);
      const enc = await encrypt(plain);
      expect(chunks(enc)).toHaveLength(Math.max(1, Math.ceil(size / CHUNK_SIZE)));
      expect((await decrypt(enc)).equals(plain)).toBe(true);
    }
  });

  it('input split into many small writes gives the same chunks', async () => {
    const plain = randomBytes(CHUNK_SIZE + 5000);
    const parts = Array.from({ length: 300 }, (_, i) => plain.subarray(Math.floor((i * plain.length) / 300), Math.floor(((i + 1) * plain.length) / 300)));
    const enc = await collect(Readable.from(parts).pipe(new EncryptStream(key.enc, 'db')));
    expect((await decrypt(enc)).equals(plain)).toBe(true);
  });

  it('rejects swapped, dropped, flipped and truncated data', async () => {
    const enc = await encrypt(randomBytes(3 * CHUNK_SIZE));
    const [a, b, c] = chunks(enc) as [Buffer, Buffer, Buffer];
    await expect(decrypt(Buffer.concat([BACKUP_MAGIC, b, a, c]))).rejects.toThrow(/authentication/);
    await expect(decrypt(Buffer.concat([BACKUP_MAGIC, a, c]))).rejects.toThrow(/authentication/);
    await expect(decrypt(Buffer.concat([BACKUP_MAGIC, a, b]))).rejects.toThrow(/truncated/);
    await expect(decrypt(enc.subarray(0, enc.length - 1))).rejects.toThrow(/truncated/);
    const flipped = Buffer.from(enc);
    flipped[BACKUP_MAGIC.length + 100]! ^= 1;
    await expect(decrypt(flipped)).rejects.toThrow(/authentication/);
    await expect(decrypt(Buffer.concat([enc, c]))).rejects.toThrow(/after the final chunk/);
  });

  it('a file renamed to another label, or the wrong key, does not decrypt', async () => {
    const enc = await encrypt(randomBytes(100), 'repos/a');
    await expect(decrypt(enc, 'repos/b')).rejects.toThrow(/authentication/);
    await expect(decrypt(enc, 'repos/a', other.enc)).rejects.toThrow(/authentication/);
    await expect(decrypt(Buffer.from('not a backup at all'), 'repos/a')).rejects.toThrow(/not a Tayyar backup/);
  });

  it('the ciphertext does not contain the plaintext', async () => {
    const plain = Buffer.from('postgres secret row '.repeat(1000));
    const enc = await encrypt(plain);
    expect(enc.includes(Buffer.from('postgres secret row'))).toBe(false);
  });

  it('manifest signature: verified with the key, rejected when changed or with another key', () => {
    const text = signManifest({ version: 1, repositories: [{ id: 'x', refs: 2 }] }, key.mac);
    expect(verifyManifest<{ version: number }>(text, key.mac).version).toBe(1);
    expect(() => verifyManifest(text.replace('"refs": 2', '"refs": 3'), key.mac)).toThrow(/does not match/);
    expect(() => verifyManifest(text, other.mac)).toThrow(/does not match/);
    expect(() => verifyManifest('{"manifest":{}}', key.mac)).toThrow(/not signed/);
  });

  it('derives distinct keys and refuses a key that is not 32 bytes', () => {
    expect(key.enc.equals(key.mac)).toBe(false);
    expect(() => backupKeys(Buffer.alloc(16))).toThrow();
  });
});
