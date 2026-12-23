import { mkdir, mkdtemp, readdir, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { extractTar, normalise, TarExtractError, type TarOptions } from './tar-extract.js';

/** One tar header (+ data) built by hand, so hostile archives can be made exactly. */
function entry(name: string, data: Buffer | string = '', type = '0', extra: { prefix?: string; size?: number; linkname?: string; badChecksum?: boolean } = {}): Buffer {
  const body = Buffer.isBuffer(data) ? data : Buffer.from(data);
  const h = Buffer.alloc(512);
  h.write(name, 0, 100, 'utf8');
  h.write('0000644\0', 100, 'latin1');
  h.write('0000000\0', 108, 'latin1');
  h.write('0000000\0', 116, 'latin1');
  h.write(`${(extra.size ?? body.length).toString(8).padStart(11, '0')}\0`, 124, 'latin1');
  h.write('00000000000\0', 136, 'latin1');
  h.write(type, 156, 'latin1');
  if (extra.linkname) h.write(extra.linkname, 157, 100, 'utf8');
  h.write('ustar\0', 257, 'latin1');
  h.write('00', 263, 'latin1');
  if (extra.prefix) h.write(extra.prefix, 345, 155, 'utf8');
  h.fill(0x20, 148, 156);
  let sum = 0;
  for (const b of h) sum += b;
  h.write(`${(extra.badChecksum ? sum + 1 : sum).toString(8).padStart(6, '0')}\0 `, 148, 'latin1');
  const pad = Buffer.alloc((512 - (body.length % 512)) % 512);
  return Buffer.concat([h, body, pad]);
}

function pax(records: Record<string, string>): Buffer {
  const lines = Object.entries(records).map(([k, v]) => {
    const rest = ` ${k}=${v}\n`;
    const bytes = (t: string) => Buffer.byteLength(t);
    let len = bytes(rest) + 1;
    while (bytes(`${len}${rest}`) !== len) len = bytes(`${len}${rest}`);
    return `${len}${rest}`;
  });
  return entry('PaxHeader', lines.join(''), 'x');
}

const END = Buffer.alloc(1024);
const LIMITS: TarOptions = { maxBytes: 1024 * 1024, maxFiles: 100, maxFileBytes: 512 * 1024, links: 'skip' };

let dir: string;
let tar: string;
let dest: string;
beforeEach(async () => {
  dir = await mkdtemp(join(tmpdir(), 'tayyar-tar-'));
  tar = join(dir, 'in.tar');
  dest = join(dir, 'out');
});
afterEach(async () => {
  await rm(dir, { recursive: true, force: true });
});

async function run(parts: Buffer[], opts: Partial<TarOptions> = {}) {
  await rm(dest, { recursive: true, force: true });
  await mkdir(dest);
  await writeFile(tar, Buffer.concat([...parts, END]));
  return extractTar(tar, dest, { ...LIMITS, ...opts });
}

async function listing(): Promise<string[]> {
  const out = await readdir(dest, { recursive: true });
  return out.map(String).sort();
}

describe('extractTar (ADR-066 §6)', () => {
  it('extracts files and directories with ustar, GNU and PAX names', async () => {
    const long = `${'d'.repeat(120)}/index.html`;
    const r = await run([
      entry('./', '', '5'),
      entry('index.html', '<h1>Merhaba</h1>'),
      entry('assets/', '', '5'),
      entry('app.js', 'console.log(1)', '0', { prefix: 'assets' }),
      entry('././@LongLink', `${long}\0`, 'L'),
      entry(long.slice(0, 99), 'uzun'),
      pax({ path: 'pax/çok-uzun-ad.txt' }),
      entry('ignored', 'pax'),
      entry('pax_global_header', '52 comment=0123456789abcdef0123456789abcdef01234567\n', 'g'),
    ]);
    expect(r).toEqual({ files: 4, bytes: 16 + 14 + 4 + 3, skippedLinks: 0 });
    expect(await readFile(join(dest, 'assets/app.js'), 'utf8')).toBe('console.log(1)');
    expect(await readFile(join(dest, long), 'utf8')).toBe('uzun');
    expect(await listing()).toContain('pax/çok-uzun-ad.txt');
  });

  it('strips leading components (Docker archives start with the folder name)', async () => {
    await run([entry('dist/', '', '5'), entry('dist/index.html', 'x'), entry('dist/a/b.css', 'y')], { stripComponents: 1 });
    expect(await listing()).toEqual(['a', 'a/b.css', 'index.html']);
  });

  it('skips symbolic links from git trees and refuses them from CI', async () => {
    const link = entry('link', '', '2', { linkname: '/etc/passwd' });
    expect((await run([link, entry('a.txt', 'a')])).skippedLinks).toBe(1);
    expect(await listing()).toEqual(['a.txt']);
    await expect(run([link], { links: 'refuse' })).rejects.toMatchObject({ text: { code: 'pages_symlink', params: { path: 'link' } } });
  });

  it.each([
    ['a parent path', entry('../evil.txt', 'x')],
    ['a nested parent path', entry('a/../../evil.txt', 'x')],
    ['an absolute path', entry('/etc/evil', 'x')],
    ['a PAX path outside', Buffer.concat([pax({ path: '../../evil' }), entry('ok.txt', 'x')])],
    ['a GNU long name outside', Buffer.concat([entry('././@LongLink', '../evil\0', 'L'), entry('ok.txt', 'x')])],
    ['a backslash', entry('a\\..\\evil', 'x')],
    ['a control character', entry('a\nb', 'x')],
  ])('refuses %s and writes nothing', async (_label, part) => {
    await expect(run([part])).rejects.toBeInstanceOf(TarExtractError);
    expect(await listing()).toEqual([]);
  });

  it.each([
    ['a hard link', entry('h', '', '1', { linkname: 'index.html' }), 'pages_hardlink'],
    ['a device', entry('dev', '', '3'), 'pages_unsupported_type'],
    ['a FIFO', entry('fifo', '', '6'), 'pages_unsupported_type'],
  ])('refuses %s', async (_label, part, code) => {
    await expect(run([part])).rejects.toThrow(code);
  });

  it('applies the limits before writing', async () => {
    await expect(run([entry('big.bin', Buffer.alloc(600 * 1024))])).rejects.toMatchObject({ text: { code: 'pages_file_too_large', params: { path: 'big.bin', max: expect.stringMatching(/ MB$/) } } });
    await expect(run([entry('a', 'x'), entry('b', 'y')], { maxFiles: 1 })).rejects.toMatchObject({ text: { code: 'pages_too_many_files', params: { max: 1 } } });
    await expect(run([entry('a', Buffer.alloc(300)), entry('b', Buffer.alloc(300))], { maxBytes: 500 })).rejects.toThrow('pages_site_too_large');
    expect(await listing()).not.toContain('b');
  });

  it('refuses a size header that points past the end, a bad checksum and a duplicate', async () => {
    await expect(run([entry('a', 'x', '0', { size: 10 * 1024 * 1024 })])).rejects.toThrow(/pages_tar_truncated|pages_site_too_large|pages_file_too_large/);
    await expect(run([entry('a', 'x', '0', { badChecksum: true })])).rejects.toThrow('pages_tar_checksum');
    await expect(run([entry('a', 'x'), entry('a', 'y')])).rejects.toThrow('pages_tar_duplicate');
  });

  it('refuses a name used both as file and folder', async () => {
    await expect(run([entry('a', 'x'), entry('a/b', 'y')])).rejects.toMatchObject({ text: { code: 'pages_dir_and_file' } });
  });

  it('accepts an empty archive', async () => {
    expect(await run([])).toEqual({ files: 0, bytes: 0, skippedLinks: 0 });
  });
});

describe('normalise', () => {
  it.each([
    ['a/b', 0, 'a/b'],
    ['./a//b/', 0, 'a/b'],
    ['dist/a', 1, 'a'],
    ['dist', 1, ''],
    ['.', 0, ''],
  ])('%j (strip %i) -> %j', (raw, strip, out) => {
    expect(normalise(raw, strip)).toBe(out);
  });

  it.each(['../a', 'a/../b', '/a', 'a\\b', 'a\0b', `${'a/'.repeat(40)}a`])('refuses %j', (raw) => {
    expect(normalise(raw, 0)).toBeNull();
  });
});
