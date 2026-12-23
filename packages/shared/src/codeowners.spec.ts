import { describe, expect, it } from 'vitest';
import { CODEOWNERS_MAX_LINES, parseCodeOwners, ruleFor } from './codeowners.js';

const ownersOf = (text: string, path: string) => ruleFor(parseCodeOwners(text).rules, path)?.owners ?? [];

describe('CODEOWNERS patterns (ADR-073 §2): GitHub documentation examples', () => {
  // https://docs.github.com/…/about-code-owners#example-of-a-codeowners-file, owners renamed
  const FILE = [
    '# These owners will be the default owners for everything in the repo.',
    '*       @global-owner1 @global-owner2',
    '*.js    @js-owner #This is an inline comment.',
    '/build/logs/ @doctocat',
    'docs/*  @docs-owner',
    'apps/ @octocat',
    '/docs/ @doctocat2',
    '/scripts/ @doctocat3 @octocat3',
    '**/logs @octocat4',
    '/apps/ @octocat5',
    '/apps/github',
  ].join('\n');

  it.each([
    ['README.md', ['global-owner1', 'global-owner2']],
    ['src/index.js', ['js-owner']],
    ['build/logs/x.txt', ['octocat4']], // later **/logs wins over /build/logs/
    ['build/logs/deep/x.txt', ['octocat4']],
    ['docs/getting-started.md', ['doctocat2']], // later /docs/ wins over docs/*
    ['docs/build-app/troubleshooting.md', ['doctocat2']],
    ['scripts/deploy.sh', ['doctocat3', 'octocat3']],
    ['deeply/nested/logs/a.log', ['octocat4']],
    ['nested/apps/a.ts', ['octocat']], // apps/ anywhere
    ['apps/a.ts', ['octocat5']],
    ['apps/github/a.ts', []], // a rule without owners: no owner
    ['apps/github', []],
  ])('%s → %j', (path, owners) => {
    expect(ownersOf(FILE, path)).toEqual(owners);
  });

  it('docs/* owns direct children only; a pattern without / matches at any depth', () => {
    expect(ownersOf('docs/* @ali', 'docs/x.md')).toEqual(['ali']);
    expect(ownersOf('docs/* @ali', 'docs/b/x.md')).toEqual([]);
    expect(ownersOf('docs/* @ali', 'src/docs/x.md')).toEqual([]);
    expect(ownersOf('*.css @ali', 'web/styles/site.css')).toEqual(['ali']);
    expect(ownersOf('odeme @ali', 'src/odeme/sepet.ts')).toEqual(['ali']);
    expect(ownersOf('/odeme @ali', 'src/odeme/sepet.ts')).toEqual([]);
    expect(ownersOf('/src/odeme/ @ali', 'src/odeme/a/b.ts')).toEqual(['ali']);
    expect(ownersOf('/src/odeme/ @ali', 'src/odeme')).toEqual([]); // a file named like the directory
  });

  it('** crosses parts, * and ? do not', () => {
    expect(ownersOf('docs/** @ali', 'docs/a/b/c.md')).toEqual(['ali']);
    expect(ownersOf('src/**/test.ts @ali', 'src/test.ts')).toEqual(['ali']);
    expect(ownersOf('src/**/test.ts @ali', 'src/x/y/test.ts')).toEqual(['ali']);
    expect(ownersOf('src/*.ts @ali', 'src/x/y.ts')).toEqual([]);
    expect(ownersOf('src/?.ts @ali', 'src/a.ts')).toEqual(['ali']);
    expect(ownersOf('src/?.ts @ali', 'src/ab.ts')).toEqual([]);
    expect(ownersOf('** @ali', 'a/b/c')).toEqual(['ali']);
  });

  it('the last matching line wins, even when it is broader', () => {
    expect(ownersOf('/src/odeme/ @odeme\n* @herkes', 'src/odeme/a.ts')).toEqual(['herkes']);
    expect(ownersOf('* @herkes\n/src/odeme/ @odeme', 'src/odeme/a.ts')).toEqual(['odeme']);
  });

  it('comments, escapes, case and repeated owners', () => {
    expect(ownersOf('\\#gizli @ali # yorum @bob', '#gizli')).toEqual(['ali']);
    expect(ownersOf('   # yorum\n\n*.md @Ayse @ayse @mehmet', 'a.md')).toEqual(['ayse', 'mehmet']);
    expect(ownersOf('a\\ b.txt @ali', 'a b.txt')).toEqual(['ali']);
    expect(ownersOf('*.TXT @ali', 'x.txt')).toEqual([]); // paths are case-sensitive
  });
});

describe('CODEOWNERS problems', () => {
  it('reports bad lines and owners with their line numbers; the rest still applies', () => {
    const parsed = parseCodeOwners(['*.md @oki', '!*.md @ali', 'src/[ab].ts @ali', '*.ts @org/ekip x@firma.com mehmet @Ge_cersiz @oki2', '/ @ali'].join('\n'));
    expect(parsed.problems).toEqual([
      { line: 2, kind: 'invalid_pattern', value: '!*.md' },
      { line: 3, kind: 'invalid_pattern', value: 'src/[ab].ts' },
      { line: 4, kind: 'unsupported_owner', value: '@org/ekip' },
      { line: 4, kind: 'unsupported_owner', value: 'x@firma.com' },
      { line: 4, kind: 'invalid_owner', value: 'mehmet' },
      { line: 4, kind: 'invalid_owner', value: '@Ge_cersiz' },
      { line: 5, kind: 'invalid_pattern', value: '/' },
    ]);
    expect(parsed.rules.map((r) => [r.line, r.owners])).toEqual([
      [1, ['oki']],
      [4, ['oki2']],
    ]);
  });

  it('a file over the limits is ignored as a whole', () => {
    expect(parseCodeOwners('* @ali\n'.repeat(CODEOWNERS_MAX_LINES))).toEqual({ rules: [], problems: [{ line: null, kind: 'too_large', value: null }] });
    expect(parseCodeOwners(`* @ali ${'#'.repeat(70_000)}`).problems[0]?.kind).toBe('too_large');
  });

  it('patterns are matched as text, not code', () => {
    const parsed = parseCodeOwners('<img/src=x/onerror=alert(1)> @ali\n(a+)+$ @bob');
    expect(parsed.problems).toEqual([]);
    expect(ruleFor(parsed.rules, '<img/src=x/onerror=alert(1)>')?.owners).toEqual(['ali']);
    expect(ruleFor(parsed.rules, 'aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa!')).toBeNull();
  });
});
