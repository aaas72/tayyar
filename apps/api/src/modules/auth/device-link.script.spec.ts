import { describe, expect, it } from 'vitest';
import { CONNECT_SCRIPT_TEXTS, connectScript } from './device-link.script.js';

const CODE = 'abcdefghijklmnopqrstuvwx';
const TURKISH = /[çğıöşüÇĞİÖŞÜ]/;

describe('connect script languages (ADR-084)', () => {
  it('Turkish is the default', () => {
    const script = connectScript('https://git.example.com', CODE);
    expect(script).toBe(connectScript('https://git.example.com', CODE, 'tr'));
    expect(script).toContain('"✓ Bağlandı: ${NAME:-$USERNAME} ($USERNAME)"');
    expect(script).toContain('fail "Kod geçersiz, kullanılmış ya da süresi dolmuş.');
  });

  it('English leaves no Turkish letters and keeps the shell variables quoted', () => {
    const script = connectScript('https://git.example.com', CODE, 'en');
    expect(script).not.toMatch(TURKISH);
    expect(script).toContain('"✓ Connected: ${NAME:-$USERNAME} ($USERNAME)"');
    expect(script).toContain('fail "Code invalid, used or expired.');
    expect(script).toContain("CODE='abcdefghijklmnopqrstuvwx'");
  });

  it('texts cannot break out of their double quotes', () => {
    for (const texts of Object.values(CONNECT_SCRIPT_TEXTS)) {
      expect(Object.keys(texts).sort()).toEqual(Object.keys(CONNECT_SCRIPT_TEXTS.tr).sort());
      for (const text of Object.values(texts)) expect(text).not.toMatch(/["`\\\n]|\$\(/);
    }
  });
});
