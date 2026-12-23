import { describe, expect, it } from 'vitest';
import { ageTone, BlameSchema } from './blame.js';

describe('blame (ADR-069)', () => {
  it('spreads ages over five tones, newest darkest', () => {
    expect([0, 19, 20, 50, 79, 80, 100].map((t) => ageTone(t, 0, 100))).toEqual([0, 0, 1, 2, 3, 4, 4]);
    expect(ageTone(5, 5, 5)).toBe(4);
    expect(ageTone(-10, 0, 100)).toBe(0);
  });

  it('parses a response', () => {
    const oid = 'a'.repeat(40);
    const b = BlameSchema.parse({
      ref: 'main',
      commit: oid,
      path: 'a.txt',
      lines: ['bir'],
      commits: { [oid]: { author: 'Ayşe', authorTime: 1, summary: 'ilk', previous: null, boundary: true } },
      ranges: [{ start: 1, count: 1, commit: oid, originalStart: 1 }],
    });
    expect(b.ranges[0]!.commit).toBe(oid);
    expect(() => BlameSchema.parse({ ...b, ranges: [{ start: 0, count: 1, commit: oid, originalStart: 1 }] })).toThrow();
  });
});
