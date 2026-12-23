import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, describe, expect, it } from 'vitest';
import { readZip, ZIP_LIMITS, ZipError } from './zip-reader.js';
import { buildZip, type TestZipEntry } from './zip-test-writer.js';

const dir = mkdtempSync(join(tmpdir(), 'tayyar-zip-'));
afterAll(() => rmSync(dir, { recursive: true, force: true }));
let n = 0;
const file = (bytes: Buffer): string => {
  const p = join(dir, `${++n}.zip`);
  writeFileSync(p, bytes);
  return p;
};
const read = async (bytes: Buffer) => {
  const out: Array<[string, string | null]> = [];
  for await (const e of readZip(file(bytes))) out.push([e.name, e.data === null ? null : e.data.toString('utf8')]);
  return out;
};
const reason = async (bytes: Buffer) => read(bytes).then(() => 'ok', (e: unknown) => (e instanceof ZipError ? e.reason : String(e)));

describe('zip reader (ADR-074 §2)', () => {
  const ENTRIES: TestZipEntry[] = [
    { name: 'GHSA-1.json', data: '{"id":"GHSA-1"}' },
    { name: 'klasor/', data: '', stored: true },
    { name: 'PYSEC-2.json', data: '{"id":"PYSEC-2"}', stored: true },
  ];

  it('reads stored and deflated entries, leaves directories out', async () => {
    expect(await read(buildZip(ENTRIES))).toEqual([
      ['GHSA-1.json', '{"id":"GHSA-1"}'],
      ['PYSEC-2.json', '{"id":"PYSEC-2"}'],
    ]);
  });

  it('reads Zip64 end records and extra fields', async () => {
    expect(await read(buildZip(ENTRIES, { zip64: true }))).toHaveLength(2);
  });

  it('an entry over the size limit comes without data, not inflated', async () => {
    expect(await read(buildZip([{ name: 'big.json', data: Buffer.alloc(ZIP_LIMITS.entryBytes + 1, 32) }, ...ENTRIES]))).toEqual([
      ['big.json', null],
      ['GHSA-1.json', '{"id":"GHSA-1"}'],
      ['PYSEC-2.json', '{"id":"PYSEC-2"}'],
    ]);
  });

  it('refuses what is not a zip, truncated or damaged archives', async () => {
    expect(await reason(Buffer.from('bu bir zip değil'))).toBe('not_zip');
    expect(await reason(Buffer.alloc(0))).toBe('not_zip');
    const good = buildZip(ENTRIES);
    expect(await reason(good.subarray(10))).toBe('corrupt');
    const flipped = Buffer.from(good);
    flipped[43] = flipped[43]! ^ 0xff; // inside the first entry's data: CRC or inflate fails
    expect(await reason(flipped)).toBe('corrupt');
  });

  it('refuses zip bombs: a lying size, a huge ratio', async () => {
    // 900 KiB of zeros declared as 10 bytes: inflating stops at the declared size
    expect(await reason(buildZip([{ name: 'a.json', data: Buffer.alloc(900 * 1024), lieSize: 10 }]))).toBe('corrupt');
    // 1 MiB of zeros deflates to ~1 KiB: over the ratio
    expect(await reason(buildZip([{ name: 'a.json', data: Buffer.alloc(ZIP_LIMITS.entryBytes) }]))).toBe('too_large');
  });

  it('refuses encrypted and unsupported methods', async () => {
    expect(await reason(buildZip([{ name: 'a', data: 'x', flags: 1 }]))).toBe('unsupported');
    expect(await reason(buildZip([{ name: 'a', data: 'x', stored: true, method: 12 }]))).toBe('unsupported');
  });
});
