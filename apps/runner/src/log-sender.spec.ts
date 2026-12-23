import { LogSender, splitUtf8 } from './log-sender.js';

describe('splitUtf8', () => {
  it('never splits a character', () => {
    const parts = splitUtf8('aşçğ€x', 3);
    expect(parts.join('')).toBe('aşçğ€x');
    for (const p of parts) expect(Buffer.byteLength(p)).toBeLessThanOrEqual(3);
    expect(splitUtf8('', 5)).toEqual([]);
  });
});

describe('LogSender', () => {
  const collect = () => {
    const sent: Array<[number, number | null, string]> = [];
    return { sent, send: async (seq: number, step: number | null, content: string) => void sent.push([seq, step, content]) };
  };

  it('numbers chunks in order, splits by size and keeps the step of each chunk', async () => {
    const c = collect();
    const s = new LogSender(c.send, { flushBytes: 10, flushMs: 1000, maxBytes: 8 });
    s.line('başla');
    s.setStep(0);
    s.write('0123456789abc');
    s.setStep(1);
    s.write('x');
    await s.close();
    expect(c.sent).toEqual([
      [0, null, 'başla\n'],
      [1, 0, '01234567'],
      [2, 0, '89abc'],
      [3, 1, 'x'],
    ]);
  });

  it('flushes after a pause', async () => {
    vi.useFakeTimers();
    const c = collect();
    const s = new LogSender(c.send, { flushBytes: 1000, flushMs: 500, maxBytes: 100 });
    s.write('yavaş ');
    s.write('çıktı');
    expect(c.sent).toEqual([]);
    await vi.advanceTimersByTimeAsync(500);
    expect(c.sent).toEqual([[0, null, 'yavaş çıktı']]);
    vi.useRealTimers();
    await s.close();
  });

  it('drops output past the log limit instead of queuing it (a flooding step must not exhaust the runner)', async () => {
    let release!: () => void;
    const gate = new Promise<void>((r) => (release = r));
    const sent: string[] = [];
    const s = new LogSender(
      async (_seq, _step, content) => {
        await gate; // the API is slower than the job
        sent.push(content);
      },
      { flushBytes: 10, flushMs: 1000, maxBytes: 10, totalBytes: 100 },
    );
    for (let i = 0; i < 100_000; i++) s.write('y\n'.repeat(5));
    release();
    await s.close();
    const total = sent.reduce((n, c) => n + Buffer.byteLength(c), 0);
    expect(total).toBeGreaterThan(100); // one chunk past the limit, so the API marks the log as cut
    expect(total).toBeLessThanOrEqual(110);
  });

  it('stops after the first failed send and close() reports it', async () => {
    let calls = 0;
    const s = new LogSender(
      async () => {
        calls++;
        throw new Error('down');
      },
      { flushBytes: 1, flushMs: 1000, maxBytes: 100 },
    );
    s.write('a');
    s.write('b');
    await expect(s.close()).rejects.toThrow('down');
    expect(calls).toBe(1);
  });
});
