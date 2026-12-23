import { gitignoreTemplate } from './gitignore-templates.js';

describe('starter .gitignore files (ADR-065 §5, ADR-084)', () => {
  it('keeps the Turkish file as it was', () => {
    expect(gitignoreTemplate('node', 'tr')).toBe(
      [
        '# Bağımlılıklar',
        'node_modules/',
        '.pnpm-store/',
        '',
        '# Derleme çıktıları',
        'dist/',
        'build/',
        'out/',
        '.next/',
        '.nuxt/',
        '.svelte-kit/',
        '.astro/',
        '.vercel/',
        '*.tsbuildinfo',
        '',
        '# Test ve önbellek',
        'coverage/',
        '.cache/',
        '.turbo/',
        '.eslintcache',
        '',
        '# Loglar',
        'npm-debug.log*',
        'yarn-debug.log*',
        'yarn-error.log*',
        'pnpm-debug.log*',
        '',
        "# Ortam dosyaları: parolalar ve API anahtarları Git'e girmez",
        '.env',
        '.env.*',
        '!.env.example',
        '',
        '# İşletim sistemi ve editör',
        '.DS_Store',
        'Thumbs.db',
        '.idea/',
        '.vscode/*',
        '!.vscode/extensions.json',
        '*.swp',
        '',
      ].join('\n'),
    );
  });

  it('has the same rules in English, only the comments differ', () => {
    for (const template of ['node', 'python'] as const) {
      const tr = gitignoreTemplate(template, 'tr').split('\n');
      const en = gitignoreTemplate(template, 'en').split('\n');
      expect(en.filter((l) => !l.startsWith('#'))).toEqual(tr.filter((l) => !l.startsWith('#')));
      expect(en.join('\n')).not.toMatch(/[çğıöşüÇĞİÖŞÜ]/);
      expect(en).toContain('!.env.example');
    }
    expect(gitignoreTemplate('python', 'en')).toContain('# Virtual environments\n.venv/');
  });
});
