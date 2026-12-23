import { describe, expect, it } from 'vitest';
import { DEPLOY_SCRIPT_TEXTS, deployConnectScript, deployRunScript } from './deploy.script.js';

const CODE = 'abcdefghijklmnopqrstuvwx';
const TURKISH = /[çğıöşüÇĞİÖŞÜ]/;

describe('deploy scripts languages (ADR-084)', () => {
  it('Turkish is the default', () => {
    const script = deployConnectScript('https://git.example.com', CODE);
    expect(script).toBe(deployConnectScript('https://git.example.com', CODE, 'tr'));
    expect(script).toContain('"✓ Sunucu bağlandı: $HOST"');
    expect(script).toContain(deployRunScript('tr'));
    expect(deployRunScript()).toContain('# Tayyar: bu sunucudaki yayın betiği');
  });

  it('English leaves no Turkish letters, deploy.sh included', () => {
    const script = deployConnectScript('https://git.example.com', CODE, 'en');
    expect(script).not.toMatch(TURKISH);
    expect(script).toContain('"✓ Server connected: $HOST"');
    expect(script).toContain(deployRunScript('en'));
    expect(deployRunScript('en')).not.toMatch(TURKISH);
    // Only the comments differ between the languages of deploy.sh.
    const code = (s: string) => s.split('\n').filter((l) => !l.startsWith('# ')).join('\n');
    expect(code(deployRunScript('en'))).toBe(code(deployRunScript('tr')));
  });

  it('a stale lock is removed: the find command keeps its escaped terminator in the generated script', () => {
    for (const locale of ['tr', 'en'] as const) {
      expect(deployRunScript(locale)).toContain('-mmin +30 -exec rmdir {} \\; 2>/dev/null');
    }
  });

  it('texts cannot break out of their double quotes', () => {
    for (const texts of Object.values(DEPLOY_SCRIPT_TEXTS)) {
      expect(Object.keys(texts).sort()).toEqual(Object.keys(DEPLOY_SCRIPT_TEXTS.tr).sort());
      for (const text of Object.values(texts).flat()) expect(text).not.toMatch(/["`\\\n]|\$\(/);
    }
  });
});
