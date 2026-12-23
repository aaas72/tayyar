/**
 * Docker's multiplexed stream (exec without a TTY): frames of an 8-byte
 * header (stream type, three zero bytes, big-endian length) and the payload.
 * Frames may arrive split across chunks; the rest waits for the next push.
 */
export class Demuxer {
  private pending: Buffer = Buffer.alloc(0);

  push(chunk: Buffer): Array<{ stream: 'stdout' | 'stderr'; data: Buffer }> {
    this.pending = this.pending.length === 0 ? chunk : Buffer.concat([this.pending, chunk]);
    const out: Array<{ stream: 'stdout' | 'stderr'; data: Buffer }> = [];
    while (this.pending.length >= 8) {
      const size = this.pending.readUInt32BE(4);
      if (this.pending.length < 8 + size) break;
      const type = this.pending[0];
      const data = this.pending.subarray(8, 8 + size);
      if (type === 1 || type === 2) out.push({ stream: type === 1 ? 'stdout' : 'stderr', data });
      this.pending = this.pending.subarray(8 + size);
    }
    return out;
  }

  /** bytes of an unfinished frame (the stream ended mid-frame) */
  get leftover(): number {
    return this.pending.length;
  }
}
