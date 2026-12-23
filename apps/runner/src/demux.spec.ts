import { Demuxer } from './demux.js';

const frame = (type: number, text: string) => {
  const data = Buffer.from(text);
  const header = Buffer.alloc(8);
  header[0] = type;
  header.writeUInt32BE(data.length, 4);
  return Buffer.concat([header, data]);
};

describe('Demuxer', () => {
  it('splits stdout and stderr frames, also when they arrive in pieces', () => {
    const all = Buffer.concat([frame(1, 'merhaba\n'), frame(2, 'hata\n'), frame(1, 'son')]);
    const d = new Demuxer();
    const out = [...d.push(all.subarray(0, 5)), ...d.push(all.subarray(5, 20)), ...d.push(all.subarray(20))];
    expect(out.map((f) => [f.stream, f.data.toString()])).toEqual([
      ['stdout', 'merhaba\n'],
      ['stderr', 'hata\n'],
      ['stdout', 'son'],
    ]);
    expect(d.leftover).toBe(0);
  });

  it('ignores stdin frames and keeps an unfinished frame', () => {
    const d = new Demuxer();
    expect(d.push(Buffer.concat([frame(0, 'x'), frame(1, 'abc').subarray(0, 9)]))).toEqual([]);
    expect(d.leftover).toBe(9);
  });
});
