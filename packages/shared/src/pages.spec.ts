import { describe, expect, it } from 'vitest';
import {
  AdminPagesRequestSchema,
  derivePagesLabel,
  isValidPagesLabel,
  normalizePagesFolder,
  PagesAuthQuerySchema,
  PagesLabelSchema,
  pagesHostLabel,
  pagesUrl,
  parsePagesHost,
  PutPagesRequestSchema,
  safePagesReturnPath,
} from './pages.js';

describe('Pages labels (ADR-066 §7)', () => {
  it.each([
    ['ali', 'site', 'ali-site'],
    ['pazarlama', 'kampanya.2026', 'pazarlama-kampanya-2026'],
    ['ekip', 'my__site--v2', 'ekip-my-site-v2'],
    ['a', '_x_', 'a-x'],
  ])('derives %s/%s -> %s', (ns, repo, label) => {
    expect(derivePagesLabel(ns, repo)).toBe(label);
  });

  it('cuts long names to 40 characters without a trailing hyphen', () => {
    const label = derivePagesLabel('proje', `${'a'.repeat(33)}-bbbb`);
    expect(label).toBe(`proje-${'a'.repeat(33)}`);
    expect(label!.length).toBeLessThanOrEqual(40);
  });

  it('never produces a double hyphen (previews use --pr-)', () => {
    expect(derivePagesLabel('x--y', 'a---b')).toBe('x-y-a-b');
  });

  it('gives null for reserved or empty results', () => {
    expect(derivePagesLabel('', '')).toBeNull();
    expect(isValidPagesLabel('pages')).toBe(false);
  });

  it.each(['a', 'site-1', 'a1b2', 'x'.repeat(40)])('accepts %s', (v) => {
    expect(PagesLabelSchema.safeParse(v).success).toBe(true);
  });

  it.each(['', '-a', 'a-', 'a--b', 'a_b', 'a.b', 'x'.repeat(41), 'www', 'api'])('refuses %s', (v) => {
    expect(PagesLabelSchema.safeParse(v).success).toBe(false);
  });

  it('lowercases input', () => {
    expect(PagesLabelSchema.parse(' Site ')).toBe('site');
  });
});

describe('Pages hosts (ADR-066 §2)', () => {
  const domain = 'pages.git.sirket';

  it('parses a site host and a preview host, port and case aside', () => {
    expect(parsePagesHost('ali-site.pages.git.sirket', domain)).toEqual({ label: 'ali-site', preview: null });
    expect(parsePagesHost('ALI-site--pr-14.Pages.Git.Sirket:8443', domain)).toEqual({ label: 'ali-site', preview: 14 });
  });

  it.each([
    'pages.git.sirket',
    'git.sirket',
    'a.b.pages.git.sirket',
    'a--b.pages.git.sirket',
    'a--pr-0.pages.git.sirket',
    'a--pr-x.pages.git.sirket',
    '-a.pages.git.sirket',
    'a.pages.git.sirket.evil',
    'apages.git.sirket',
  ])('refuses %s', (host) => {
    expect(parsePagesHost(host, domain)).toBeNull();
  });

  it('is off without a domain', () => {
    expect(parsePagesHost('a.pages.localhost', '')).toBeNull();
  });

  it('builds host labels and URLs', () => {
    expect(pagesHostLabel('site', null)).toBe('site');
    expect(pagesHostLabel('site', 7)).toBe('site--pr-7');
    expect(pagesUrl('https', domain, 'site')).toBe('https://site.pages.git.sirket/');
    expect(pagesUrl('http', 'pages.localhost', 'site', 3, '8080')).toBe('http://site--pr-3.pages.localhost:8080/');
  });
});

describe('Pages folder', () => {
  it.each([
    ['', ''],
    ['/', ''],
    ['.', ''],
    ['./', ''],
    ['dist', 'dist'],
    ['/dist/', 'dist'],
    ['./build/web', 'build/web'],
    ['.vitepress/dist', '.vitepress/dist'],
  ])('%j -> %j', (input, out) => {
    expect(normalizePagesFolder(input)).toBe(out);
  });

  it.each(['..', '../x', 'a/../b', 'a//b', 'a\\b', 'a/./b', 'a b', `${'a/'.repeat(11)}a`])('refuses %j', (input) => {
    expect(normalizePagesFolder(input)).toBeNull();
  });
});

describe('PutPagesRequestSchema', () => {
  it('fills defaults', () => {
    expect(PutPagesRequestSchema.parse({ source: 'branch', branch: 'main' })).toEqual({
      source: 'branch',
      branch: 'main',
      folder: '',
      visibility: 'repository',
      spa: false,
      previews: true,
    });
  });

  it('refuses unknown fields and bad values', () => {
    expect(PutPagesRequestSchema.safeParse({ source: 'branch', branch: 'main', public: true }).success).toBe(false);
    expect(PutPagesRequestSchema.safeParse({ source: 'ftp', branch: 'main' }).success).toBe(false);
    expect(PutPagesRequestSchema.safeParse({ source: 'branch', branch: 'main', visibility: 'anyone' }).success).toBe(false);
    expect(PutPagesRequestSchema.safeParse({ source: 'branch', branch: '-x' }).success).toBe(false);
    expect(PutPagesRequestSchema.safeParse({ source: 'branch', branch: 'main', folder: '../etc' }).success).toBe(false);
  });
});

describe('Pages login hand-off (ADR-066 §4)', () => {
  it.each([
    ['/', '/'],
    ['/a/b?x=1#y', '/a/b?x=1#y'],
    ['//evil.example', '/'],
    ['/\\evil.example', '/'],
    ['https://evil.example', '/'],
    ['javascript:alert(1)', '/'],
    ['/a\nb', '/'],
    ['', '/'],
  ])('return path %j -> %j', (input, out) => {
    expect(safePagesReturnPath(input)).toBe(out);
  });

  it('parses the auth query', () => {
    expect(PagesAuthQuerySchema.parse({ site: 'site', preview: '4' })).toEqual({ site: 'site', preview: 4, path: '/' });
    expect(PagesAuthQuerySchema.safeParse({ site: 'site', code: 'x' }).success).toBe(false);
  });

  it('requires a reason for the admin stop', () => {
    expect(AdminPagesRequestSchema.safeParse({ enabled: false, reason: 'kısa' }).success).toBe(false);
    expect(AdminPagesRequestSchema.safeParse({ enabled: false, reason: 'Kişisel veri yayında' }).success).toBe(true);
  });
});
