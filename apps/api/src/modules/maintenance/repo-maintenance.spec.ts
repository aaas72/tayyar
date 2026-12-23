import { FSCK_SAMPLE, fsckDue, fsckWindow, maintenanceDue, needsMaintenance, parseCountObjects } from './repo-maintenance.js';

const HOUR = 3_600_000;
const at = (iso: string) => new Date(iso);

describe('repository maintenance (ADR-081)', () => {
  it('reads git count-objects -v', () => {
    const out = 'count: 12\nsize: 48\nin-pack: 300\npacks: 2\nsize-pack: 1000\nprune-packable: 0\ngarbage: 0\nsize-garbage: 0\n';
    expect(parseCountObjects(out)).toEqual({ loose: 12, packs: 2, sizeKib: 1048 });
    expect(parseCountObjects('')).toEqual({ loose: 0, packs: 0, sizeKib: 0 });
  });

  it('only repositories with loose objects or more than two packs are repacked (two = main + cruft pack)', () => {
    expect(needsMaintenance({ loose: 0, packs: 1, sizeKib: 10 })).toBe(false);
    expect(needsMaintenance({ loose: 0, packs: 0, sizeKib: 0 })).toBe(false);
    expect(needsMaintenance({ loose: 1, packs: 1, sizeKib: 10 })).toBe(true);
    expect(needsMaintenance({ loose: 0, packs: 2, sizeKib: 10 })).toBe(false);
    expect(needsMaintenance({ loose: 0, packs: 3, sizeKib: 10 })).toBe(true);
  });

  it('runs at its hour once a day, and at any hour after two days without a run', () => {
    const now = at('2026-12-24T00:10:00Z');
    expect(maintenanceDue(null, now, 0)).toBe(true);
    expect(maintenanceDue(at('2026-12-23T00:05:00Z'), now, 0)).toBe(true);
    // already ran this hour (a second tick, or a restart)
    expect(maintenanceDue(at('2026-12-24T00:01:00Z'), now, 0)).toBe(false);
    // not its hour
    expect(maintenanceDue(at('2026-12-23T00:05:00Z'), at('2026-12-24T09:00:00Z'), 0)).toBe(false);
    // the server was off at night for two days: catch up whenever it is up
    expect(maintenanceDue(at('2026-12-22T00:05:00Z'), at('2026-12-24T09:00:00Z'), 0)).toBe(true);
    expect(maintenanceDue(at('2026-12-23T21:05:00Z'), at('2026-12-24T21:10:00Z'), 21)).toBe(true);
  });

  it('the integrity check is weekly, at the same hour', () => {
    const hour = 0;
    expect(fsckDue(null, at('2026-12-24T13:00:00Z'), hour)).toBe(true);
    expect(fsckDue(at('2026-12-17T00:40:00Z'), at('2026-12-24T00:10:00Z'), hour)).toBe(true);
    expect(fsckDue(at('2026-12-20T00:40:00Z'), at('2026-12-24T00:10:00Z'), hour)).toBe(false);
    expect(fsckDue(at('2026-12-17T00:40:00Z'), at('2026-12-24T09:00:00Z'), hour)).toBe(false);
    expect(fsckDue(at('2026-12-14T00:40:00Z'), at('2026-12-24T09:00:00Z'), hour)).toBe(true);
  });

  it('the weekly sample is a window that moves on, so every repository is checked in turn', () => {
    const few = ['a', 'b', 'c'];
    expect(fsckWindow(few, at('2026-12-24T00:00:00Z'))).toEqual(few);
    const many = Array.from({ length: 60 }, (_, i) => `r${String(i).padStart(2, '0')}`);
    const seen = new Set<string>();
    for (let week = 0; week < 3; week++) {
      const sample = fsckWindow(many, new Date(Date.parse('2026-12-24T00:00:00Z') + week * 7 * 24 * HOUR));
      expect(sample).toHaveLength(FSCK_SAMPLE);
      expect(new Set(sample).size).toBe(FSCK_SAMPLE);
      for (const id of sample) seen.add(id);
    }
    expect(seen.size).toBe(60);
  });
});
