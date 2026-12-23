import { describe, expect, it } from 'vitest';
import { ACTIVITY_WEEKS, activityRange, activityToday } from './profile.js';

/** ADR-047 §5: the calendar's days and weeks. */
describe('activity calendar range', () => {
  it('starts on a Monday 52 weeks before this week and ends today', () => {
    // 2026-12-06 is a Sunday: this week's Monday is 2026-11-30
    expect(activityRange('2026-12-06')).toEqual({ from: '2025-12-01', to: '2026-12-06' });
    // on a Monday the current week is just today
    expect(activityRange('2026-11-30')).toEqual({ from: '2025-12-01', to: '2026-11-30' });
    // across a leap day
    expect(activityRange('2028-03-01').from).toBe('2027-03-01');
  });

  it('always spans whole weeks: from is a Monday, at most 53 weeks back', () => {
    for (const today of ['2026-01-01', '2026-06-15', '2026-12-31', '2027-02-28']) {
      const { from } = activityRange(today);
      const start = new Date(`${from}T00:00:00Z`);
      expect(start.getUTCDay()).toBe(1);
      const days = (Date.parse(`${today}T00:00:00Z`) - start.getTime()) / 86_400_000;
      expect(days).toBeGreaterThanOrEqual((ACTIVITY_WEEKS - 1) * 7);
      expect(days).toBeLessThan(ACTIVITY_WEEKS * 7);
    }
  });

  it("today is the company's date (Europe/Istanbul, UTC+3), not the server's", () => {
    expect(activityToday(new Date('2026-12-06T20:59:59Z'))).toBe('2026-12-06');
    expect(activityToday(new Date('2026-12-06T21:00:00Z'))).toBe('2026-12-07');
  });
});
