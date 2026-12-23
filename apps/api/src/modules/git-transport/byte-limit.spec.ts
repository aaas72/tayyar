import { Readable, Writable } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import { createGunzip, gzipSync } from 'node:zlib';
import { BodyTooLargeError, byteLimit } from './byte-limit.js';

const sink = (into: Buffer[]) =>
  new Writable({
    write(chunk: Buffer, _enc, cb) {
      into.push(chunk);
      cb();
    },
  });

describe('byteLimit', () => {
  it('passes a body up to the limit unchanged', async () => {
    const out: Buffer[] = [];
    await pipeline(Readable.from([Buffer.alloc(600, 1), Buffer.alloc(424, 2)]), byteLimit(1024), sink(out));
    expect(Buffer.concat(out).length).toBe(1024);
  });

  it('fails once one byte more has flowed', async () => {
    await expect(pipeline(Readable.from([Buffer.alloc(1024), Buffer.alloc(1)]), byteLimit(1024), sink([]))).rejects.toBeInstanceOf(
      BodyTooLargeError,
    );
  });

  it('also bounds the decompressed size of a small gzip body (gzip bomb)', async () => {
    const bomb = gzipSync(Buffer.alloc(4 * 1024 * 1024));
    expect(bomb.length).toBeLessThan(64 * 1024);
    await expect(
      pipeline(Readable.from([bomb]), byteLimit(1024 * 1024), createGunzip(), byteLimit(1024 * 1024), sink([])),
    ).rejects.toBeInstanceOf(BodyTooLargeError);
  });
});
