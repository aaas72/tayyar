import { createCipheriv, createDecipheriv, createHash, createHmac, hkdfSync, randomBytes, timingSafeEqual, type Hash } from 'node:crypto';
import { Transform, type TransformCallback } from 'node:stream';

/**
 * Backup encryption (ADR-050 §4): AES-256-GCM in 1 MiB chunks.
 *
 *   file  = MAGIC chunk+
 *   chunk = flags(1) length(4, big endian) nonce(12) ciphertext(length) tag(16)
 *
 * The additional data of every chunk binds it to its file label, its index
 * and the final flag, so dropping, reordering or swapping chunks between
 * files fails, and a file cut after a non-final chunk is rejected. An empty
 * input still has one (empty) final chunk.
 */
export const BACKUP_MAGIC = Buffer.from('TYRBAK01');
export const CHUNK_SIZE = 1024 * 1024;
const FINAL = 0x01;
const HEADER = 1 + 4 + 12;
const TAG = 16;

export class BackupCryptoError extends Error {}

/** Separate keys for encryption and the manifest signature, from the one backup key. */
export function backupKeys(master: Buffer): { enc: Buffer; mac: Buffer } {
  if (master.length !== 32) throw new BackupCryptoError('backup key must be 32 bytes');
  const derive = (info: string) => Buffer.from(hkdfSync('sha256', master, Buffer.alloc(0), info, 32));
  return { enc: derive('tayyar backup encryption v1'), mac: derive('tayyar backup manifest v1') };
}

const aad = (label: string, index: number, flags: number) => Buffer.from(`${label}\0${index}\0${flags}`);

export class EncryptStream extends Transform {
  private pending: Buffer = Buffer.alloc(0);
  private index = 0;

  constructor(
    private readonly key: Buffer,
    private readonly label: string,
  ) {
    super();
    this.push(BACKUP_MAGIC);
  }

  override _transform(chunk: Buffer, _enc: BufferEncoding, done: TransformCallback): void {
    this.pending = this.pending.length ? Buffer.concat([this.pending, chunk]) : chunk;
    // Emit only while more than a chunk is pending: the last one is final.
    while (this.pending.length > CHUNK_SIZE) {
      this.seal(this.pending.subarray(0, CHUNK_SIZE), 0);
      this.pending = this.pending.subarray(CHUNK_SIZE);
    }
    done();
  }

  override _flush(done: TransformCallback): void {
    this.seal(this.pending, FINAL);
    done();
  }

  private seal(plain: Buffer, flags: number): void {
    const nonce = randomBytes(12);
    const cipher = createCipheriv('aes-256-gcm', this.key, nonce, { authTagLength: TAG });
    cipher.setAAD(aad(this.label, this.index++, flags));
    const body = Buffer.concat([cipher.update(plain), cipher.final()]);
    const head = Buffer.alloc(HEADER);
    head.writeUInt8(flags, 0);
    head.writeUInt32BE(plain.length, 1);
    nonce.copy(head, 5);
    this.push(Buffer.concat([head, body, cipher.getAuthTag()]));
  }
}

export class DecryptStream extends Transform {
  private buffer: Buffer = Buffer.alloc(0);
  private index = 0;
  private sawMagic = false;
  private finished = false;

  constructor(
    private readonly key: Buffer,
    private readonly label: string,
  ) {
    super();
  }

  override _transform(chunk: Buffer, _enc: BufferEncoding, done: TransformCallback): void {
    this.buffer = this.buffer.length ? Buffer.concat([this.buffer, chunk]) : chunk;
    try {
      this.drain();
      done();
    } catch (error) {
      done(error as Error);
    }
  }

  override _flush(done: TransformCallback): void {
    try {
      this.drain();
      if (!this.finished || this.buffer.length > 0) throw new BackupCryptoError('backup file is truncated');
      done();
    } catch (error) {
      done(error as Error);
    }
  }

  private drain(): void {
    if (!this.sawMagic) {
      if (this.buffer.length < BACKUP_MAGIC.length) return;
      if (!this.buffer.subarray(0, BACKUP_MAGIC.length).equals(BACKUP_MAGIC)) throw new BackupCryptoError('not a Tayyar backup file');
      this.buffer = this.buffer.subarray(BACKUP_MAGIC.length);
      this.sawMagic = true;
    }
    while (this.buffer.length >= HEADER) {
      if (this.finished) throw new BackupCryptoError('data after the final chunk');
      const flags = this.buffer.readUInt8(0);
      const length = this.buffer.readUInt32BE(1);
      if ((flags & ~FINAL) !== 0 || length > CHUNK_SIZE) throw new BackupCryptoError('corrupt chunk header');
      if (this.buffer.length < HEADER + length + TAG) return;
      const nonce = this.buffer.subarray(5, HEADER);
      const body = this.buffer.subarray(HEADER, HEADER + length);
      const tag = this.buffer.subarray(HEADER + length, HEADER + length + TAG);
      const decipher = createDecipheriv('aes-256-gcm', this.key, nonce, { authTagLength: TAG });
      decipher.setAAD(aad(this.label, this.index++, flags));
      decipher.setAuthTag(tag);
      let plain: Buffer;
      try {
        plain = Buffer.concat([decipher.update(body), decipher.final()]);
      } catch {
        throw new BackupCryptoError('backup chunk failed authentication (wrong key, changed or reordered data)');
      }
      if (!(flags & FINAL) && length !== CHUNK_SIZE) throw new BackupCryptoError('short non-final chunk');
      this.push(plain);
      this.buffer = this.buffer.subarray(HEADER + length + TAG);
      if (flags & FINAL) this.finished = true;
    }
  }
}

/** Passes data through and counts bytes and SHA-256. */
export class HashStream extends Transform {
  private readonly hash: Hash = createHash('sha256');
  bytes = 0;

  override _transform(chunk: Buffer, _enc: BufferEncoding, done: TransformCallback): void {
    this.hash.update(chunk);
    this.bytes += chunk.length;
    done(null, chunk);
  }

  digest(): string {
    return this.hash.digest('hex');
  }
}

/** manifest.json = { manifest, hmac }: the HMAC covers the exact JSON text of `manifest`. */
export function signManifest(manifest: object, macKey: Buffer): string {
  const text = JSON.stringify(manifest);
  return `${JSON.stringify({ manifest: JSON.parse(text) as unknown, hmac: createHmac('sha256', macKey).update(text).digest('hex') }, null, 2)}\n`;
}

export function verifyManifest<T>(fileText: string, macKey: Buffer): T {
  let parsed: { manifest?: unknown; hmac?: unknown };
  try {
    parsed = JSON.parse(fileText) as typeof parsed;
  } catch {
    throw new BackupCryptoError('manifest is not JSON');
  }
  if (typeof parsed.hmac !== 'string' || !/^[0-9a-f]{64}$/.test(parsed.hmac) || typeof parsed.manifest !== 'object' || parsed.manifest === null) {
    throw new BackupCryptoError('manifest is not signed');
  }
  const expected = createHmac('sha256', macKey).update(JSON.stringify(parsed.manifest)).digest();
  if (!timingSafeEqual(expected, Buffer.from(parsed.hmac, 'hex'))) throw new BackupCryptoError('manifest signature does not match (wrong key or changed manifest)');
  return parsed.manifest as T;
}
