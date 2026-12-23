import { LANGUAGES_SHOWN, OTHER_LANGUAGE, languageBreakdown, languageOf } from './languages.js';

describe('language breakdown (ADR-079)', () => {
  it('knows languages by extension and by file name', () => {
    expect(languageOf('src/app.tsx')?.[0]).toBe('TypeScript');
    expect(languageOf('index.HTML')?.[0]).toBe('HTML');
    expect(languageOf('styles/site.css')?.[0]).toBe('CSS');
    expect(languageOf('Dockerfile')?.[0]).toBe('Dockerfile');
    expect(languageOf('deploy/Dockerfile.prod')?.[0]).toBe('Dockerfile');
    expect(languageOf('resources/views/home.blade.php')?.[0]).toBe('Blade');
    expect(languageOf('app/Http/Kernel.php')?.[0]).toBe('PHP');
  });

  it('leaves out data, prose, vendored and generated files', () => {
    for (const p of ['README.md', 'package.json', 'config.yml', 'notes.txt', 'node_modules/react/index.js', 'vendor/lib.php', 'dist/app.js', 'public/app.min.js', 'app.js.map', 'Makefile.bak', '.gitignore', 'LICENSE']) {
      expect(languageOf(p)).toBeNull();
    }
  });

  it('sums by size, largest first, with one-decimal percentages', () => {
    const stats = languageBreakdown([
      { path: 'a.ts', size: 600 },
      { path: 'b.ts', size: 150 },
      { path: 'index.html', size: 200 },
      { path: 'site.css', size: 50 },
      { path: 'README.md', size: 10_000 },
    ]);
    expect(stats).toEqual([
      { name: 'TypeScript', color: '#3178c6', bytes: 750, percent: 75 },
      { name: 'HTML', color: '#e34c26', bytes: 200, percent: 20 },
      { name: 'CSS', color: '#663399', bytes: 50, percent: 5 },
    ]);
    expect(languageBreakdown([{ path: 'README.md', size: 5 }])).toEqual([]);
  });

  it(`folds everything past ${LANGUAGES_SHOWN - 1} languages into "${OTHER_LANGUAGE}"`, () => {
    const exts = ['ts', 'js', 'html', 'css', 'py', 'go', 'rs', 'java', 'rb', 'php'];
    const stats = languageBreakdown(exts.map((e, i) => ({ path: `f.${e}`, size: 100 - i })));
    expect(stats).toHaveLength(LANGUAGES_SHOWN);
    expect(stats.at(-1)).toMatchObject({ name: OTHER_LANGUAGE, other: true, bytes: 93 + 92 + 91 });
  });
});
