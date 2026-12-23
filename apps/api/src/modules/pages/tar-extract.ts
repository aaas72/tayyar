import { open, mkdir, type FileHandle } from 'node:fs/promises';
import { join } from 'node:path';
import { serverText, type ServerText, type TextParams } from '../../core/i18n/server-text.js';

/**
 * A small, strict tar reader for Pages builds (ADR-066 §6): `git archive`
 * output (branch source) and the CI output a runner sends (Docker's archive
 * API). No dependency: the format subset is small and the checks matter
 * more than the features.
 *
 * Accepted: regular files and directories (ustar, GNU and PAX long names,
 * PAX size). Symbolic links are skipped or refused (`links`); hard links,
 * devices, FIFOs and unknown types are refused. Every path is normalised
 * and must stay inside the destination: no absolute paths, no `..`, no
 * backslashes or control characters. Limits apply before anything is
 * written. Files are created with fixed modes (0644 / 0755); owners and
 * times from the archive are ignored.
 */

/** A refused archive; `text` is a code the web words (ADR-084), safe to show (no content). */
export class TarExtractError extends Error {
  readonly text: ServerText;
  constructor(code: string, params?: TextParams) {
    super(code);
    this.name = 'TarExtractError';
    this.text = serverText(code, params);
  }
}

export interface TarLimits {
  maxBytes: number;
  maxFiles: number;
  maxFileBytes: number;
}

export interface TarOptions extends TarLimits {
  /** Leading path components to drop (Docker archives start with the folder's own name). */
  stripComponents?: number;
  /** `skip`: ignore symbolic links (git trees); `refuse`: fail the build (CI output). */
  links: 'skip' | 'refuse';
}

export interface TarResult {
  files: number;
  bytes: number;
  skippedLinks: number;
}

const BLOCK = 512;
const COPY_CHUNK = 64 * 1024;
const MAX_PATH = 1024;
const MAX_DEPTH = 32;
const MAX_PAX = 64 * 1024;

const mb = (n: number) => `${Math.round(n / (1024 * 1024))} MB`;

export async function extractTar(tarPath: string, dest: string, opts: TarOptions): Promise<TarResult> {
  const fh = await open(tarPath, 'r');
  try {
    return await read(fh, dest, opts);
  } finally {
    await fh.close();
  }
}

async function read(fh: FileHandle, dest: string, opts: TarOptions): Promise<TarResult> {
  const { size } = await fh.stat();
  const header = Buffer.alloc(BLOCK);
  const result: TarResult = { files: 0, bytes: 0, skippedLinks: 0 };
  const dirs = new Set<string>(['']);
  let pos = 0;
  let longName: string | null = null;
  let pax: Record<string, string> = {};

  while (pos + BLOCK <= size) {
    await readExactly(fh, header, pos);
    pos += BLOCK;
    if (header.every((b) => b === 0)) break;
    if (!checksumOk(header)) throw new TarExtractError('pages_tar_checksum');

    const type = String.fromCharCode(header[156] ?? 0);
    let entrySize = parseNumber(header.subarray(124, 136));
    if (pax.size !== undefined) entrySize = Number(pax.size);
    if (!Number.isSafeInteger(entrySize) || entrySize < 0) throw new TarExtractError('pages_tar_bad_size');
    const dataStart = pos;
    const next = dataStart + Math.ceil(entrySize / BLOCK) * BLOCK;
    if (next > size) throw new TarExtractError('pages_tar_truncated');

    if (type === 'x' || type === 'L' || type === 'g' || type === 'K') {
      if (entrySize > MAX_PAX) throw new TarExtractError('pages_tar_header_too_large');
      const data = Buffer.alloc(entrySize);
      await readExactly(fh, data, dataStart);
      if (type === 'x') pax = parsePax(data);
      else if (type === 'L') longName = cString(data);
      // 'g' (git archive writes the commit id there) and 'K' (long link target) carry nothing we use
      pos = next;
      continue;
    }

    const rawName = pax.path ?? longName ?? ustarName(header);
    pax = {};
    longName = null;
    const path = normalise(rawName, opts.stripComponents ?? 0);
    pos = next;
    if (path === null) throw new TarExtractError('pages_tar_bad_path', { path: printable(rawName) });

    switch (type) {
      case '5':
        if (path !== '') await makeDir(dest, path, dirs);
        break;
      case '0':
      case '\0':
      case '7': {
        if (path === '') throw new TarExtractError('pages_tar_unnamed');
        if (entrySize > opts.maxFileBytes) throw new TarExtractError('pages_file_too_large', { path: printable(path), max: mb(opts.maxFileBytes) });
        if (result.files + 1 > opts.maxFiles) throw new TarExtractError('pages_too_many_files', { max: opts.maxFiles });
        if (result.bytes + entrySize > opts.maxBytes) throw new TarExtractError('pages_site_too_large', { max: mb(opts.maxBytes) });
        const slash = path.lastIndexOf('/');
        if (slash > 0) await makeDir(dest, path.slice(0, slash), dirs);
        if (dirs.has(path)) throw new TarExtractError('pages_dir_and_file', { path: printable(path) });
        await copy(fh, dataStart, entrySize, join(dest, path));
        result.files += 1;
        result.bytes += entrySize;
        break;
      }
      case '2':
        if (opts.links === 'refuse') throw new TarExtractError('pages_symlink', { path: printable(path) });
        result.skippedLinks += 1;
        break;
      case '1':
        throw new TarExtractError('pages_hardlink', { path: printable(path) });
      default:
        throw new TarExtractError('pages_unsupported_type', { path: printable(path) });
    }
  }
  return result;
}

async function readExactly(fh: FileHandle, buf: Buffer, position: number): Promise<void> {
  let done = 0;
  while (done < buf.length) {
    const { bytesRead } = await fh.read(buf, done, buf.length - done, position + done);
    if (bytesRead === 0) throw new TarExtractError('pages_tar_truncated');
    done += bytesRead;
  }
}

async function copy(fh: FileHandle, start: number, length: number, target: string): Promise<void> {
  // 'wx': the destination is a fresh directory; a second entry with the same name is refused
  let out: FileHandle;
  try {
    out = await open(target, 'wx', 0o644);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'EEXIST') throw new TarExtractError('pages_tar_duplicate');
    throw error;
  }
  try {
    const buf = Buffer.alloc(Math.min(COPY_CHUNK, Math.max(length, 1)));
    let done = 0;
    while (done < length) {
      const want = Math.min(buf.length, length - done);
      const { bytesRead } = await fh.read(buf, 0, want, start + done);
      if (bytesRead === 0) throw new TarExtractError('pages_tar_truncated');
      await out.write(buf, 0, bytesRead);
      done += bytesRead;
    }
  } finally {
    await out.close();
  }
}

async function makeDir(dest: string, path: string, dirs: Set<string>): Promise<void> {
  if (dirs.has(path)) return;
  try {
    await mkdir(join(dest, path), { recursive: true, mode: 0o755 });
  } catch (error) {
    const code = (error as NodeJS.ErrnoException).code;
    if (code === 'EEXIST' || code === 'ENOTDIR') throw new TarExtractError('pages_dir_and_file', { path: printable(path) });
    throw error;
  }
  let p = path;
  while (p && !dirs.has(p)) {
    dirs.add(p);
    const i = p.lastIndexOf('/');
    p = i < 0 ? '' : p.slice(0, i);
  }
}

/**
 * `./a/b`, `a//b/` → `a/b`; the root itself → `''`. Null for anything that
 * could leave the destination or confuse URL mapping.
 */
export function normalise(raw: string, strip: number): string | null {
  // eslint-disable-next-line no-control-regex -- refusing control characters is the point
  if (raw.length > MAX_PATH * 4 || /[\\\0-\x1f\x7f]/.test(raw)) return null;
  if (raw.startsWith('/')) return null;
  const parts = raw.split('/').filter((p) => p !== '' && p !== '.');
  if (parts.some((p) => p === '..')) return null;
  const kept = parts.slice(strip);
  if (parts.length < strip) return '';
  const path = kept.join('/');
  if (path.length > MAX_PATH || kept.length > MAX_DEPTH) return null;
  return path;
}

function checksumOk(h: Buffer): boolean {
  const stored = parseNumber(h.subarray(148, 156));
  let sum = 0;
  for (let i = 0; i < BLOCK; i++) sum += i >= 148 && i < 156 ? 0x20 : (h[i] ?? 0);
  return sum === stored;
}

/** Octal, NUL/space-terminated; or GNU base-256 when the high bit is set. */
function parseNumber(field: Buffer): number {
  if (((field[0] ?? 0) & 0x80) !== 0) {
    let n = (field[0] ?? 0) & 0x7f;
    for (let i = 1; i < field.length; i++) n = n * 256 + (field[i] ?? 0);
    return n;
  }
  const text = field.toString('latin1').replace(/[\0 ]+$/, '').trim();
  if (text === '') return 0;
  if (!/^[0-7]+$/.test(text)) return Number.NaN;
  return parseInt(text, 8);
}

function cString(b: Buffer): string {
  const end = b.indexOf(0);
  return b.subarray(0, end < 0 ? b.length : end).toString('utf8');
}

function ustarName(h: Buffer): string {
  const name = cString(h.subarray(0, 100));
  const magic = h.subarray(257, 263).toString('latin1');
  const prefix = magic === 'ustar\0' ? cString(h.subarray(345, 500)) : '';
  return prefix ? `${prefix}/${name}` : name;
}

/** PAX records: `<length> <key>=<value>\n`. Only `path` and `size` are used. */
function parsePax(data: Buffer): Record<string, string> {
  const out: Record<string, string> = {};
  let i = 0;
  while (i < data.length) {
    const space = data.indexOf(0x20, i);
    if (space < 0) break;
    const len = Number(data.subarray(i, space).toString('latin1'));
    if (!Number.isSafeInteger(len) || len <= 0 || i + len > data.length) throw new TarExtractError('pages_tar_pax');
    const record = data.subarray(space + 1, i + len - 1).toString('utf8');
    const eq = record.indexOf('=');
    if (eq > 0) {
      const key = record.slice(0, eq);
      if (key === 'path' || key === 'size') out[key] = record.slice(eq + 1);
    }
    i += len;
  }
  if (out.size !== undefined && !/^\d{1,15}$/.test(out.size)) throw new TarExtractError('pages_tar_pax_size');
  return out;
}

/** For messages: no control characters, at most 200 characters. */
function printable(s: string): string {
  // eslint-disable-next-line no-control-regex -- refusing control characters is the point
  const clean = s.replace(/[\0-\x1f\x7f]/g, '?');
  return clean.length > 200 ? `${clean.slice(0, 200)}…` : clean;
}
