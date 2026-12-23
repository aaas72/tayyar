import { CI_LOG_CHUNK_MAX_BYTES, CI_LOG_MAX_BYTES } from '@tayyar/shared';

/** Cuts UTF-8 text into pieces of at most `max` bytes without splitting a character. */
export function splitUtf8(text: string, max: number): string[] {
  const bytes = Buffer.from(text, 'utf8');
  const out: string[] = [];
  let start = 0;
  while (start < bytes.length) {
    let end = Math.min(start + max, bytes.length);
    // back off continuation bytes (10xxxxxx) so a character stays whole
    while (end < bytes.length && end > start && (bytes[end]! & 0xc0) === 0x80) end--;
    out.push(bytes.subarray(start, end).toString('utf8'));
    start = end;
  }
  return out;
}

export type SendChunk = (seq: number, step: number | null, content: string) => Promise<void>;

/**
 * Collects job output and sends it in numbered chunks (ADR-060 §12): when
 * enough is buffered, after a short pause, and when the step changes.
 * Chunks go out one at a time in order; after the first failure nothing more
 * is sent and close() rethrows it.
 *
 * Output beyond the job's log limit is dropped here: the API cuts the log
 * there anyway, and a step like `yes` writes far faster than chunks can be
 * sent, so queuing it would fill the runner's memory and take every other
 * job on this runner down with it. One chunk past the limit still goes, so
 * the API marks the log as cut.
 */
export class LogSender {
  private seq = 0;
  private step: number | null = null;
  private buffer = '';
  private timer: NodeJS.Timeout | null = null;
  private chain: Promise<void> = Promise.resolve();
  private failure: unknown = null;
  /** bytes handed to the send chain so far */
  private queued = 0;

  constructor(
    private readonly send: SendChunk,
    private readonly opts: { flushBytes: number; flushMs: number; maxBytes: number; totalBytes?: number } = { flushBytes: 32 * 1024, flushMs: 1000, maxBytes: CI_LOG_CHUNK_MAX_BYTES },
  ) {}

  private get full(): boolean {
    return this.queued > (this.opts.totalBytes ?? CI_LOG_MAX_BYTES);
  }

  write(text: string): void {
    if (text.length === 0 || this.full) return;
    this.buffer += text;
    if (Buffer.byteLength(this.buffer) >= this.opts.flushBytes) this.flush();
    else if (!this.timer) this.timer = setTimeout(() => this.flush(), this.opts.flushMs);
  }

  line(text: string): void {
    this.write(`${text}\n`);
  }

  /** Later output belongs to `step` (null: platform lines). */
  setStep(step: number | null): void {
    this.flush();
    this.step = step;
  }

  flush(): void {
    if (this.timer) {
      clearTimeout(this.timer);
      this.timer = null;
    }
    if (this.buffer.length === 0) return;
    const step = this.step;
    const pieces = splitUtf8(this.buffer, this.opts.maxBytes);
    this.buffer = '';
    for (const piece of pieces) {
      if (this.full) break;
      this.queued += Buffer.byteLength(piece);
      const seq = this.seq++;
      this.chain = this.chain.then(async () => {
        if (this.failure) return;
        try {
          await this.send(seq, step, piece);
        } catch (error) {
          this.failure = error;
        }
      });
    }
  }

  async close(): Promise<void> {
    this.flush();
    await this.chain;
    if (this.failure) throw this.failure;
  }
}
