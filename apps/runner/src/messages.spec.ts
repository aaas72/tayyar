import { describe, expect, it } from 'vitest';
import { RUNNER_MESSAGES, runnerMessages } from './messages.js';

const TURKISH = /[çğıöşüÇĞİÖŞÜ]/;

/** Every message, with sample values, as text. */
function render(locale: 'tr' | 'en'): string[] {
  return Object.values(RUNNER_MESSAGES[locale]).map((v) => (typeof v === 'function' ? (v as (...a: unknown[]) => string)('x', 1) : v));
}

describe('runner messages (ADR-084)', () => {
  it('English has every Turkish message, none empty, no Turkish letters', () => {
    expect(Object.keys(RUNNER_MESSAGES.en).sort()).toEqual(Object.keys(RUNNER_MESSAGES.tr).sort());
    for (const text of render('en')) {
      expect(text.trim()).not.toBe('');
      expect(text).not.toMatch(TURKISH);
    }
  });

  it('a missing or unknown language (an older API) is Turkish', () => {
    expect(runnerMessages(undefined)).toBe(RUNNER_MESSAGES.tr);
    expect(runnerMessages('de')).toBe(RUNNER_MESSAGES.tr);
    expect(runnerMessages('en')).toBe(RUNNER_MESSAGES.en);
  });
});
