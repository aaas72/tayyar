import { mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { pagesContentType, pathSegments, resolvePagesPath } from './pages-files.js';

describe('pages files (ADR-066 §5)', () => {
  let root: string;
  beforeAll(() => {
    root = mkdtempSync(join(tmpdir(), 'tayyar-pages-files-'));
    mkdirSync(join(root, 'docs/api'), { recursive: true });
    mkdirSync(join(root, 'empty'));
    writeFileSync(join(root, 'index.html'), 'home');
    writeFileSync(join(root, 'about.html'), 'about');
    writeFileSync(join(root, 'docs/index.html'), 'docs');
    writeFileSync(join(root, 'docs/api/v1.json'), '{}');
    writeFileSync(join(root, 'app.js'), '1');
    symlinkSync('/etc/passwd', join(root, 'link.txt'));
  });
  afterAll(() => rmSync(root, { recursive: true, force: true }));

  const rel = async (path: string, spa = false, query = '') => {
    const r = await resolvePagesPath(root, path, query, spa);
    return r.kind === 'file' ? { file: r.file.slice(root.length + 1), status: r.status } : r;
  };

  it('resolves index files, .html and directories', async () => {
    expect(await rel('/')).toEqual({ file: 'index.html', status: 200 });
    expect(await rel('/about')).toEqual({ file: 'about.html', status: 200 });
    expect(await rel('/about.html')).toEqual({ file: 'about.html', status: 200 });
    expect(await rel('/docs/')).toEqual({ file: 'docs/index.html', status: 200 });
    expect(await rel('/docs', false, '?x=1')).toEqual({ kind: 'redirect', location: '/docs/?x=1' });
    expect(await rel('/docs/api/v1.json')).toEqual({ file: 'docs/api/v1.json', status: 200 });
    expect(await rel('/%61pp.js')).toEqual({ file: 'app.js', status: 200 });
  });

  it('missing paths: SPA fallback, 404.html, or nothing', async () => {
    expect(await rel('/nope')).toEqual({ kind: 'missing' });
    expect(await rel('/empty')).toEqual({ kind: 'missing' });
    expect(await rel('/nope/deep', true)).toEqual({ file: 'index.html', status: 200 });
    writeFileSync(join(root, '404.html'), 'not found');
    expect(await rel('/nope')).toEqual({ file: '404.html', status: 404 });
    rmSync(join(root, '404.html'));
  });

  it('never follows links or leaves the build', async () => {
    expect(await rel('/link.txt')).toEqual({ kind: 'missing' });
    for (const bad of ['/../etc/passwd', '/docs/../../x', '/%2e%2e/x', '/a%2fb', '/a%5cb', '/a%00b', '//x', '/a//b', '/%E0%A4%A', 'x']) {
      expect(await rel(bad)).toEqual({ kind: 'bad' });
    }
    expect(pathSegments('/a/b/')).toEqual(['a', 'b', '']);
  });

  it('content types come from a fixed table', () => {
    expect(pagesContentType('a.HTML')).toBe('text/html; charset=utf-8');
    expect(pagesContentType('x.woff2')).toBe('font/woff2');
    expect(pagesContentType('x.svg')).toBe('image/svg+xml; charset=utf-8');
    expect(pagesContentType('Makefile')).toBe('application/octet-stream');
    expect(pagesContentType('x.exe')).toBe('application/octet-stream');
  });
});
