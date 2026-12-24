import { describe, expect, it } from 'vitest';
import { JOB_TEXTS, TRUNCATED_NOTES } from './ci-runner.service.js';
import { duration } from './ci-settle.js';

describe('CI statuses and job errors in the run starter\'s language (ADR-084/085)', () => {
  const from = new Date('2026-12-24T10:00:00Z');
  const to = new Date('2026-12-24T10:01:05Z');

  it('Turkish stays as before; English has no Turkish letters', () => {
    expect(JOB_TEXTS.tr.success(duration(from, to))).toBe('Başarılı · 1 dk 5 sn');
    expect(JOB_TEXTS.tr.stepFailed('Test')).toBe('"Test" adımı başarısız');
    expect(JOB_TEXTS.en.success(duration(from, to, 'en'))).toBe('Successful · 1m 5s');
    expect(JOB_TEXTS.en.stepFailed('Test')).toBe('Step "Test" failed');
    expect(duration(from, new Date('2026-12-24T10:00:09Z'), 'en')).toBe('9s');
    const english = Object.values(JOB_TEXTS.en).map((v) => (typeof v === 'function' ? v('x') : v)).join(' ') + TRUNCATED_NOTES.en;
    expect(english).not.toMatch(/[çğıöşüÇĞİÖŞÜ]/);
    expect(Object.keys(JOB_TEXTS.en).sort()).toEqual(Object.keys(JOB_TEXTS.tr).sort());
  });
});
