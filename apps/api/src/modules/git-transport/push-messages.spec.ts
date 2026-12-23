import { describe, expect, it } from 'vitest';
import { TRUNCATED_NOTES } from '../ci/ci-runner.service.js';
import { SECRET_RULES, SECRET_RULE_LABELS_EN, scanLine } from '../secret-scan/secret-rules.js';
import type { SecretFinding } from '../secret-scan/secret-scan.service.js';
import { PUSH_MESSAGES, secretMessages } from './push-policy.service.js';

const TURKISH = /[çğıöşüÇĞİÖŞÜ]/;
const finding = (): SecretFinding => {
  const [f] = scanLine('src/config.js', `const key = "AKIA${'Q'.repeat(16)}";`);
  return { ...f!, commit: 'a'.repeat(40), path: 'src/config.js', line: 2 };
};

describe('push messages (ADR-084)', () => {
  it('Turkish stays as it was (default)', () => {
    const lines = secretMessages([finding()]);
    expect(lines).toEqual(secretMessages([finding()], 'tr'));
    expect(lines[0]).toBe('push reddedildi: gizli bilgi (secret) içeriyor olabilir. Değer gösterilmez, yalnızca ilk karakterleri:');
    expect(lines[1]).toBe('  aaaaaaa src/config.js:2  AWS erişim anahtarı  AKIA… (20 karakter)');
    expect(PUSH_MESSAGES.tr.scanIncomplete('timeout')).toMatch(/^secret taraması tamamlanamadı \(süre doldu\)/);
  });

  it('English: header, label, preview and advice, no Turkish letters', () => {
    const many = Array.from({ length: 21 }, finding);
    const lines = secretMessages(many, 'en');
    expect(lines[0]).toBe('push refused: it may contain a secret. Values are not shown, only their first characters:');
    expect(lines[1]).toBe('  aaaaaaa src/config.js:2  AWS access key  AKIA… (20 characters)');
    expect(lines).toContain('  … and 1 more finding(s).');
    for (const line of lines) expect(line).not.toMatch(TURKISH);
    expect(PUSH_MESSAGES.en.scanIncomplete('timeout')).not.toMatch(TURKISH);
    expect(PUSH_MESSAGES.en.scanIncomplete('too_large')).toContain('change too large');
  });

  it('every secret rule has an English label', () => {
    for (const rule of SECRET_RULES) {
      expect(SECRET_RULE_LABELS_EN[rule.id], rule.id).toBeTruthy();
      expect(SECRET_RULE_LABELS_EN[rule.id]).not.toMatch(TURKISH);
    }
  });

  it('the CI log truncation note in both languages', () => {
    expect(TRUNCATED_NOTES.tr).toBe('\n[Tayyar] Log 4 MB sınırına ulaştı; devamı kaydedilmedi.\n');
    expect(TRUNCATED_NOTES.en).not.toMatch(TURKISH);
  });
});
