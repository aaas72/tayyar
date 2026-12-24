import { describe, expect, it } from 'vitest';
import { CI_CONFIG_PROBLEMS, CI_SUGGESTED_CONFIG, CiConfigSchema, ciConfigProblemText, ciSuggestedConfig, isCiConfigProblem } from './ci.js';
import { DELETED_USER_DISPLAY_NAMES } from './admin.js';
import { deviceTokenName, deviceTokenNames } from './device-link.js';
import { defaultCommitMessage } from './edit.js';
import { SUGGESTED_LABELS, suggestedLabels } from './issue.js';
import { LOCALES } from './locale.js';
import { suggestionMessage } from './pull.js';

/** Texts that end up in repositories, commits and error messages (ADR-084 stage 4). */
const TURKISH = /[çğıöşüÇĞİÖŞÜ]/;

describe('generated texts follow the language, Turkish by default', () => {
  it('suggested CI configuration', () => {
    expect(ciSuggestedConfig()).toBe(CI_SUGGESTED_CONFIG);
    expect(CI_SUGGESTED_CONFIG).toContain("# Tayyar CI: her push'ta ve main'e açılan PR'larda çalışır.");
    expect(CI_SUGGESTED_CONFIG).toContain('- name: Bağımlılıkları kur');
    const en = ciSuggestedConfig('en');
    expect(en).not.toMatch(TURKISH);
    expect(en).toContain('- name: Install dependencies');
    // the same configuration, only the comment and step names differ
    expect(en.replace(/^#.*$|name: .*$/gm, '')).toBe(CI_SUGGESTED_CONFIG.replace(/^#.*$|name: .*$/gm, ''));
  });

  it('suggested labels keep their colours in every language', () => {
    expect(suggestedLabels()).toBe(SUGGESTED_LABELS);
    expect(SUGGESTED_LABELS.map((l) => l.name)).toEqual(['hata', 'iyileştirme', 'soru', 'belgeler']);
    const en = suggestedLabels('en');
    expect(en.map((l) => l.name)).toEqual(['bug', 'enhancement', 'question', 'documentation']);
    expect(en.map((l) => l.color)).toEqual(SUGGESTED_LABELS.map((l) => l.color));
    for (const l of en) expect(`${l.name} ${l.description}`).not.toMatch(TURKISH);
  });

  it('default commit messages', () => {
    expect(defaultCommitMessage('delete', 'eski.md')).toBe('eski.md silindi');
    expect(defaultCommitMessage('update', 'README.md', 1, 'en')).toBe('Update README.md');
    expect(defaultCommitMessage('create', 'a.md', 1, 'en')).toBe('Create a.md');
    expect(defaultCommitMessage('delete', 'a.md', 1, 'en')).toBe('Delete a.md');
    expect(defaultCommitMessage('move', 'a.md', 1, 'en')).toBe('Move a.md');
    expect(defaultCommitMessage('upload', 'logo.png', 1, 'en')).toBe('Upload logo.png');
    expect(defaultCommitMessage('upload', 'logo.png', 3, 'en')).toBe('Upload 3 files');
  });

  it('suggestion commit message', () => {
    expect(suggestionMessage(1)).toBe('Öneri uygulandı');
    expect(suggestionMessage(2)).toBe('2 öneri uygulandı');
    expect(suggestionMessage(1, 'en')).toBe('Apply suggestion');
    expect(suggestionMessage(2, 'en')).toBe('Apply 2 suggestions');
  });
});

describe('CI configuration codes', () => {
  it('the schemas report codes; the API turns them into text', () => {
    const r = CiConfigSchema.safeParse({ jobs: { build: { image: 'node', steps: ['x'] } } });
    expect(r.success).toBe(false);
    const code = r.error!.issues[0]!.message;
    expect(isCiConfigProblem(code)).toBe(true);
    expect(ciConfigProblemText(code)).toBe('İmaj etiketi gerekli (ör. node:22).');
    expect(ciConfigProblemText(code, 'en')).toBe('The image needs a tag (e.g. node:22).');
  });

  it('every code has a text in every language, English without Turkish letters', () => {
    for (const code of CI_CONFIG_PROBLEMS) {
      for (const locale of LOCALES) expect(ciConfigProblemText(code, locale)).not.toBe(code);
      expect(ciConfigProblemText(code, 'en')).not.toMatch(TURKISH);
    }
  });

  it('any other message passes through unchanged', () => {
    expect(ciConfigProblemText('Geçersiz girdi')).toBe('Geçersiz girdi');
    expect(ciConfigProblemText('constructor', 'en')).toBe('constructor');
  });
});

describe('names written once, in one language (ADR-085)', () => {
  it('a deleted account keeps a neutral name in the deleting administrator\'s language', () => {
    expect(DELETED_USER_DISPLAY_NAMES).toEqual({ tr: 'Silinmiş kullanıcı', en: 'Deleted user' });
  });

  it('a computer\'s token is named in the person\'s language; every variant is known for the replacement', () => {
    expect(deviceTokenName('mac')).toBe('Bilgisayar: mac');
    expect(deviceTokenName('mac', 'en')).toBe('Computer: mac');
    expect(deviceTokenName('', 'en')).toBe('Computer: unnamed');
    expect(deviceTokenNames('mac')).toEqual(['Bilgisayar: mac', 'Computer: mac']);
  });
});
