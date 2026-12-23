import { buildReleaseNotes, escapeMarkdown } from './release-notes.js';

describe('release notes Markdown (ADR-044 §7)', () => {
  it('lists pull requests, commits and the comparison', () => {
    const md = buildReleaseNotes({
      tagName: 'v1.1.0',
      previousTag: 'v1.0.0',
      pulls: [{ number: 12, title: 'Giriş sayfası', author: 'ali' }],
      commits: [{ oid: 'abcdef0123456789abcdef0123456789abcdef01', subject: 'Düzeltme', authorName: 'Ayşe' }],
      truncated: false,
    });
    expect(md).toBe(
      ['## Neler değişti', '', '- Giriş sayfası (#12), ali', '', "## Commit'ler", '', '- `abcdef0` Düzeltme (Ayşe)', '', '**Karşılaştırma:** `v1.0.0...v1.1.0`', ''].join('\n'),
    );
  });

  it('has no pull request section without pull requests; says when empty, cut or first', () => {
    const md = buildReleaseNotes({ tagName: 'v1.0.0', previousTag: null, pulls: [], commits: [], truncated: true });
    expect(md).not.toContain('Neler değişti');
    expect(md).toContain('Bu aralıkta commit yok.');
    expect(md).toContain('_Liste kısaltıldı');
    expect(md).toContain('**İlk sürüm:** `v1.0.0`');
  });

  it('words the headings in English for an English account (ADR-084), the user text as written', () => {
    const md = buildReleaseNotes(
      {
        tagName: 'v1.1.0',
        previousTag: 'v1.0.0',
        pulls: [{ number: 12, title: 'Login page', author: 'ali' }],
        commits: [{ oid: 'abcdef0123456789abcdef0123456789abcdef01', subject: 'Fix', authorName: 'Ali' }],
        truncated: false,
      },
      'en',
    );
    expect(md).toBe(["## What's changed", '', '- Login page (#12), ali', '', '## Commits', '', '- `abcdef0` Fix (Ali)', '', '**Comparison:** `v1.0.0...v1.1.0`', ''].join('\n'));
    const first = buildReleaseNotes({ tagName: 'v1.0.0', previousTag: null, pulls: [], commits: [], truncated: true }, 'en');
    expect(first).toContain('No commits in this range.');
    expect(first).toContain('_The list was cut');
    expect(first).toContain('**First release:** `v1.0.0`');
    expect(first).not.toMatch(/[çğıöşüÇĞİÖŞÜ]/);
  });

  it('escapes user text: no links, images, HTML, code or headings get through', () => {
    for (const payload of ['[x](javascript:alert(1))', '![i](http://evil/x.png)', '<img src=x onerror=alert(1)>', '`code`', '# heading', '*bold* _it_', 'a\n## injected', '&lt;b&gt;']) {
      const escaped = escapeMarkdown(payload);
      expect(escaped).not.toMatch(/(^|[^\\])[[\]<>`#*_!&]/);
      expect(escaped).not.toContain('\n');
    }
    const md = buildReleaseNotes({ tagName: 'v1.0.0', previousTag: null, pulls: [{ number: 1, title: '[x](javascript:alert(1))', author: 'a' }], commits: [], truncated: false });
    expect(md).toContain('- \\[x\\]\\(javascript:alert\\(1\\)\\) (#1), a');
  });
});
