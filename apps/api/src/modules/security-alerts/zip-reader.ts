/**
 * A small ZIP reader for OSV archives (ADR-074 §2): central directory,
 * Zip64, stored and deflate entries, CRC checked. The archive comes from
 * the internet or an upload, so every size is bounded before anything is
 * inflated, and entries are never written to disk. No dependency.
 */
import { open, type FileHandle } from 'node:fs/promises';
import { crc32, inflateRawSync } from 'node:zlib';

export const ZIP_LIMITS = {
  entries: 500_000,
  centralDirectoryBytes: 128 * 1024 * 1024,
  entryBytes: 1024 * 1024,
  totalBytes: 4 * 1024 * 1024 * 1024,
  /** inflated / compressed, per entry */
  ratio: 1_000,
} as const;

export class ZipError extends Error {
  constructor(readonly reason: 'not_zip' | 'too_many_entries' | 'too_large' | 'corrupt' | 'unsupported') {
    super(`zip: ${reason}`);
    this.name = 'ZipError';
  }
}

export interface ZipEntry {
  name: string;
  /** null when the entry is over ZIP_LIMITS.entryBytes (skipped, not inflated) */
  data: Buffer | null;
}

interface CentralEntry {
  name: string;
  flags: number;
  method: number;
  crc: number;
  compressed: number;
  size: number;
  offset: number;
}

const SIG_EOCD = 0x06054b50;
const SIG_ZIP64_LOCATOR = 0x07064b50;
const SIG_ZIP64_EOCD = 0x06064b50;
const SIG_CENTRAL = 0x02014b50;
const SIG_LOCAL = 0x04034b50;
const U32 = 0xffffffff;

async function readAt(fh: FileHandle, position: number, length: number): Promise<Buffer> {
  const buf = Buffer.alloc(length);
  const { bytesRead } = await fh.read(buf, 0, length, position);
  if (bytesRead !== length) throw new ZipError('corrupt');
  return buf;
}

/** A 64-bit little-endian number that must fit a JS number. */
function u64(buf: Buffer, at: number): number {
  const v = buf.readBigUInt64LE(at);
  if (v > BigInt(Number.MAX_SAFE_INTEGER)) throw new ZipError('corrupt');
  return Number(v);
}

async function centralDirectory(fh: FileHandle, fileSize: number): Promise<{ count: number; size: number; offset: number }> {
  if (fileSize < 22) throw new ZipError('not_zip');
  const tailLength = Math.min(fileSize, 22 + 0xffff);
  const tail = await readAt(fh, fileSize - tailLength, tailLength);
  let at = -1;
  for (let i = tail.length - 22; i >= 0; i--) {
    if (tail.readUInt32LE(i) === SIG_EOCD) {
      at = i;
      break;
    }
  }
  if (at < 0) throw new ZipError('not_zip');
  let count = tail.readUInt16LE(at + 10);
  let size = tail.readUInt32LE(at + 12);
  let offset = tail.readUInt32LE(at + 16);
  if (count === 0xffff || size === U32 || offset === U32) {
    const locatorAt = fileSize - tailLength + at - 20;
    if (locatorAt < 0) throw new ZipError('corrupt');
    const locator = await readAt(fh, locatorAt, 20);
    if (locator.readUInt32LE(0) !== SIG_ZIP64_LOCATOR) throw new ZipError('corrupt');
    const eocd64At = u64(locator, 8);
    if (eocd64At + 56 > fileSize) throw new ZipError('corrupt');
    const eocd64 = await readAt(fh, eocd64At, 56);
    if (eocd64.readUInt32LE(0) !== SIG_ZIP64_EOCD) throw new ZipError('corrupt');
    count = u64(eocd64, 32);
    size = u64(eocd64, 40);
    offset = u64(eocd64, 48);
  }
  if (count > ZIP_LIMITS.entries) throw new ZipError('too_many_entries');
  if (size > ZIP_LIMITS.centralDirectoryBytes) throw new ZipError('too_large');
  if (offset + size > fileSize) throw new ZipError('corrupt');
  return { count, size, offset };
}

function parseCentral(cd: Buffer, count: number): CentralEntry[] {
  const out: CentralEntry[] = [];
  let p = 0;
  for (let n = 0; n < count; n++) {
    if (p + 46 > cd.length || cd.readUInt32LE(p) !== SIG_CENTRAL) throw new ZipError('corrupt');
    const nameLength = cd.readUInt16LE(p + 28);
    const extraLength = cd.readUInt16LE(p + 30);
    const commentLength = cd.readUInt16LE(p + 32);
    const end = p + 46 + nameLength + extraLength + commentLength;
    if (end > cd.length) throw new ZipError('corrupt');
    const entry: CentralEntry = {
      name: cd.toString('utf8', p + 46, p + 46 + nameLength),
      flags: cd.readUInt16LE(p + 8),
      method: cd.readUInt16LE(p + 10),
      crc: cd.readUInt32LE(p + 16),
      compressed: cd.readUInt32LE(p + 20),
      size: cd.readUInt32LE(p + 24),
      offset: cd.readUInt32LE(p + 42),
    };
    // Zip64 extra field: the 64-bit values of the fields that were 0xffffffff, in this order
    let e = p + 46 + nameLength;
    const extraEnd = e + extraLength;
    while (e + 4 <= extraEnd) {
      const id = cd.readUInt16LE(e);
      const length = cd.readUInt16LE(e + 2);
      if (e + 4 + length > extraEnd) throw new ZipError('corrupt');
      if (id === 0x0001) {
        let q = e + 4;
        const take = (): number => {
          if (q + 8 > e + 4 + length) throw new ZipError('corrupt');
          const v = u64(cd, q);
          q += 8;
          return v;
        };
        if (entry.size === U32) entry.size = take();
        if (entry.compressed === U32) entry.compressed = take();
        if (entry.offset === U32) entry.offset = take();
      }
      e += 4 + length;
    }
    out.push(entry);
    p = end;
  }
  return out;
}

/**
 * The files of a ZIP archive, in central directory order. Directories are
 * left out; an entry over the size limit comes with `data: null`. Throws
 * ZipError on anything malformed, encrypted, unsupported or too large.
 */
export async function* readZip(path: string): AsyncGenerator<ZipEntry> {
  const fh = await open(path, 'r');
  try {
    const { size: fileSize } = await fh.stat();
    const dir = await centralDirectory(fh, fileSize);
    const entries = parseCentral(await readAt(fh, dir.offset, dir.size), dir.count);
    let total = 0;
    for (const entry of entries) {
      if (entry.name.endsWith('/')) continue;
      if (entry.flags & 0x1) throw new ZipError('unsupported'); // encrypted
      if (entry.method !== 0 && entry.method !== 8) throw new ZipError('unsupported');
      if (entry.size > ZIP_LIMITS.entryBytes) {
        yield { name: entry.name, data: null };
        continue;
      }
      if (entry.size > 0 && entry.size / Math.max(entry.compressed, 1) > ZIP_LIMITS.ratio) throw new ZipError('too_large');
      total += entry.size;
      if (total > ZIP_LIMITS.totalBytes) throw new ZipError('too_large');
      if (entry.offset + 30 > fileSize) throw new ZipError('corrupt');
      const local = await readAt(fh, entry.offset, 30);
      if (local.readUInt32LE(0) !== SIG_LOCAL) throw new ZipError('corrupt');
      const start = entry.offset + 30 + local.readUInt16LE(26) + local.readUInt16LE(28);
      if (start + entry.compressed > fileSize) throw new ZipError('corrupt');
      const raw = await readAt(fh, start, entry.compressed);
      let data: Buffer;
      if (entry.method === 0) data = raw;
      else {
        try {
          // the declared size bounds the output: a lying header cannot inflate more
          data = inflateRawSync(raw, { maxOutputLength: Math.max(entry.size, 1) });
        } catch {
          throw new ZipError('corrupt');
        }
      }
      if (data.length !== entry.size || crc32(data) !== entry.crc) throw new ZipError('corrupt');
      yield { name: entry.name, data };
    }
  } finally {
    await fh.close();
  }
}
