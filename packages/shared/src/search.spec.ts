import { describe, expect, it } from 'vitest';
import { CODE_SEARCH_DEFAULTS, excludedByPath, extensionOf, languageOf, parseCodeQuery, shortTerm } from './search.js';

const parse = (q: string) => {
  const r = parseCodeQuery(q);
  if (!r.ok) throw new Error(r.error);
  return r.query;
};

describe('parseCodeQuery (ADR-068 §5)', () => {
  it('splits words and keeps quoted phrases', () => {
    expect(parse('useAuth  "export function" token').terms).toEqual(['useAuth', 'export function', 'token']);
    expect(parse('"a \\"b\\" \\\\c"').terms).toEqual(['a "b" \\c']);
    expect(parse('"unclosed phrase').terms).toEqual(['unclosed phrase']);
  });

  it('reads the qualifiers, quoted values too', () => {
    expect(parse('foo repo:Web/Site path:/src/ ext:.TS lang:typescript case:yes')).toEqual({
      terms: ['foo'],
      repo: { namespace: 'web', slug: 'site' },
      path: 'src/',
      ext: 'ts',
      lang: 'typescript',
      caseSensitive: true,
    });
    expect(parse('foo path:"my docs/"').path).toBe('my docs/');
    expect(parse('foo lang:C#').lang).toBe('csharp');
    expect(parse('foo case:no').caseSensitive).toBe(false);
  });

  it('keeps every special character of a term as text', () => {
    for (const t of ["it's", '-rf', '*', '%', '_', '\\', ';', '$(whoami)', '`id`', 'a|b', '--', 'http://x.test/a?b=c']) {
      expect(parse(t).terms).toEqual([t]);
    }
    expect(parse(`"'; DROP TABLE users; --"`).terms).toEqual(["'; DROP TABLE users; --"]);
    // an unknown key is part of the term
    expect(parse('http://example.test foo:bar').terms).toEqual(['http://example.test', 'foo:bar']);
  });

  it('refuses empty, long, repeated and invalid queries', () => {
    const err = (q: string) => (parseCodeQuery(q) as { error: string }).error;
    expect(err('')).toBe('query_empty');
    expect(err('   ext:ts')).toBe('query_empty');
    expect(err('x'.repeat(CODE_SEARCH_DEFAULTS.queryChars + 1))).toBe('query_too_long');
    expect(err('a b c d e f g h i')).toBe('too_many_terms');
    expect(err('foo ext:ts ext:js')).toBe('qualifier_repeated');
    expect(err('foo repo:onlyname')).toBe('qualifier_invalid');
    expect(err('foo ext:a/b')).toBe('qualifier_invalid');
    expect(err('foo case:maybe')).toBe('qualifier_invalid');
    expect(err('foo path:')).toBe('qualifier_invalid');
    expect(err('foo lang:klingon')).toBe('language_unknown');
  });

  it('turns control characters into separators', () => {
    expect(parse('a\u0000b').terms).toEqual(['a', 'b']);
  });

  it('names the term too short for a global search', () => {
    expect(shortTerm(parse('ab useAuth'))).toBe('ab');
    expect(shortTerm(parse('çşğ useAuth'))).toBeNull();
  });
});

describe('languages and exclusions (ADR-068 §3)', () => {
  it('maps extensions and well-known names', () => {
    expect(extensionOf('src/App.TSX')).toBe('tsx');
    expect(extensionOf('.gitignore')).toBe('');
    expect(languageOf('src/App.tsx')).toBe('typescript');
    expect(languageOf('docker/Dockerfile')).toBe('dockerfile');
    expect(languageOf('Makefile')).toBe('makefile');
    expect(languageOf('data.bin')).toBeNull();
  });

  it('keeps vendored, lock, secret and minified files out', () => {
    expect(excludedByPath('node_modules/react/index.js')).toBe('vendored');
    expect(excludedByPath('web/node_modules/x.js')).toBe('vendored');
    expect(excludedByPath('pnpm-lock.yaml')).toBe('lock_file');
    expect(excludedByPath('app/package-lock.json')).toBe('lock_file');
    expect(excludedByPath('.env')).toBe('secret_file');
    expect(excludedByPath('api/.env.production')).toBe('secret_file');
    expect(excludedByPath('certs/server.KEY')).toBe('secret_file');
    expect(excludedByPath('id_ed25519')).toBe('secret_file');
    expect(excludedByPath('dist/app.min.js')).toBe('minified');
    expect(excludedByPath('public/logo.PNG')).toBe('binary');
    expect(excludedByPath('.env.example')).toBeNull();
    expect(excludedByPath('src/env.ts')).toBeNull();
    expect(excludedByPath('docs/keys.md')).toBeNull();
  });
});
