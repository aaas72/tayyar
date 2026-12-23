import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { gitSync, gitTestConfig, tempStorageRoot } from '../../../test/helpers/git-fixture.js';
import { GitTimeoutError } from './git.errors.js';
import { GitReader, parseBlamePorcelain, unquotePath } from './git-reader.js';
import { GitRunner } from './git-runner.js';
import { RepoStorage } from './repo-storage.js';

const ID = '0193a3c0-4444-7abc-8def-0000000000bb';
const XSS = '<img src=x onerror="alert(1)">';

/** One line of `git blame --line-porcelain`: every field repeated on every line. */
interface PorcelainLine {
  commit: string;
  original: number;
  final: number;
  author: string;
  authorTime: number;
  summary: string;
  previous: string | null;
  boundary: boolean;
  content: string;
}

/** An independent reading of git's own output, for the parity check (B1). */
function lineByLine(out: string): PorcelainLine[] {
  const result: PorcelainLine[] = [];
  let line: Partial<PorcelainLine> = {};
  for (const row of out.split('\n')) {
    if (row.startsWith('\t')) {
      result.push({ previous: null, boundary: false, ...line, content: row.slice(1) } as PorcelainLine);
      line = {};
      continue;
    }
    const parts = row.split(' ');
    if (/^[0-9a-f]{40}$/.test(parts[0] ?? '') && parts.length >= 3) {
      line = { commit: parts[0], original: Number(parts[1]), final: Number(parts[2]) };
    } else if (parts[0] === 'author') line.author = row.slice(7);
    else if (parts[0] === 'author-time') line.authorTime = Number(parts[1]);
    else if (parts[0] === 'summary') line.summary = row.slice(8);
    else if (parts[0] === 'previous') line.previous = row.slice(9);
    else if (parts[0] === 'boundary') line.boundary = true;
  }
  return result;
}

describe('GitReader.blame (real git, ADR-069)', () => {
  let root: string;
  let reader: GitReader;
  let gitDir: string;
  const commits: string[] = [];

  /** A commit with exactly `files`, by `author` at `date`, on main. */
  function commit(files: Record<string, string>, author: string, date: string, message: string): string {
    const indexDir = mkdtempSync(join(tmpdir(), 'tayyar-blame-index-'));
    const env = { GIT_INDEX_FILE: join(indexDir, 'index'), GIT_AUTHOR_NAME: author, GIT_AUTHOR_EMAIL: 'kisi@example.invalid', GIT_AUTHOR_DATE: date, GIT_COMMITTER_DATE: date };
    try {
      for (const [path, content] of Object.entries(files)) {
        const oid = gitSync(gitDir, ['hash-object', '-w', '--stdin'], content);
        gitSync(gitDir, ['update-index', '--add', '--cacheinfo', `100644,${oid},${path}`], undefined, env);
      }
      const tree = gitSync(gitDir, ['write-tree'], undefined, env);
      const parent = commits.at(-1);
      const oid = gitSync(gitDir, ['commit-tree', ...(parent ? ['-p', parent] : []), '-m', message, tree], undefined, env);
      gitSync(gitDir, ['update-ref', 'refs/heads/main', oid]);
      commits.push(oid);
      return oid;
    } finally {
      rmSync(indexDir, { recursive: true, force: true });
    }
  }

  const quoted = 'belge/"tırnak" ü.txt';

  beforeAll(async () => {
    root = tempStorageRoot();
    const config = gitTestConfig(root);
    const runner = new GitRunner(config);
    await runner.onModuleInit();
    const storage = new RepoStorage(config, runner);
    await storage.onModuleInit();
    gitDir = await storage.create(ID, 'main');
    reader = new GitReader(runner);

    commit(
      { 'src/app.ts': `﻿bir\niki\nüç\n${XSS}\nbeş\n`, [quoted]: 'a\nb\n', 'bos.txt': '' },
      'Ayşe <Yılmaz>',
      '2026-01-01T10:00:00Z',
      `İlk sürüm ${XSS}`,
    );
    commit(
      { 'src/app.ts': `﻿bir\nİKİ\nÜÇ\n${XSS}\nbeş\naltı\n`, [quoted]: 'a\nB\n', 'bos.txt': '' },
      'Mehmet',
      '2026-02-01T10:00:00Z',
      'İkinci ve üçüncü satır',
    );
    // a rename with one changed line: blame follows the file to its old path
    commit(
      { 'src/main.ts': `﻿BİR\nİKİ\nÜÇ\n${XSS}\n\n\tsekme\r\nemoji 🙂\nbeş\naltı\n`, [quoted]: 'a\nB\n', 'bos.txt': '' },
      'Elif',
      '2026-03-01T10:00:00Z',
      'main.ts adını aldı',
    );
  });
  afterAll(() => rmSync(root, { recursive: true, force: true }));

  it('matches git blame line by line: commit, original line, author, time, summary, previous, boundary, content (B1)', async () => {
    const head = commits.at(-1)!;
    for (const path of ['src/main.ts', quoted]) {
      const ours = await reader.blame(gitDir, head, path, 10_000);
      const git = lineByLine(gitSync(gitDir, ['blame', '--line-porcelain', head, '--', path]));
      expect(ours.lines.length).toBe(git.length);
      git.forEach((g, i) => {
        expect(g.final).toBe(i + 1);
        expect(ours.originalLines[i]).toBe(g.original);
        const range = ours.ranges.find((r) => r.start <= i + 1 && i + 1 < r.start + r.count)!;
        expect(range.commit).toBe(g.commit);
        const c = ours.commits[g.commit]!;
        expect({ author: c.author, authorTime: c.authorTime, summary: c.summary, boundary: c.boundary }).toEqual({ author: g.author, authorTime: g.authorTime, summary: g.summary, boundary: g.boundary });
        expect(c.previous ? `${c.previous.oid} ${c.previous.path}` : null).toBe(g.previous === null ? null : `${g.previous.slice(0, 40)} ${unquotePath(g.previous.slice(41))}`);
        // the byte order mark is not part of the first line's text
        expect(ours.lines[i]).toBe(i === 0 ? g.content.replace(/^﻿/, '') : g.content);
      });
      // ranges cover the file once, in order
      expect(ours.ranges.reduce((n, r) => (expect(r.start).toBe(n + 1), n + r.count), 0)).toBe(git.length);
    }
  });

  it('follows the rename, marks the first commit as boundary, keeps text as text', async () => {
    const [c1, c2, c3] = commits as [string, string, string];
    const b = await reader.blame(gitDir, c3, 'src/main.ts', 10_000);
    const byLine = (n: number) => b.ranges.find((r) => r.start <= n && n < r.start + r.count)!.commit;
    expect([1, 2, 3, 4, 5, 6, 7, 8, 9].map(byLine)).toEqual([c3, c2, c2, c1, c3, c3, c3, c1, c2]);
    expect(b.commits[c3]!.previous).toEqual({ oid: c2, path: 'src/app.ts' });
    expect(b.commits[c2]!.previous).toEqual({ oid: c1, path: 'src/app.ts' });
    // git drops < and > from names
    expect(b.commits[c1]).toMatchObject({ author: 'Ayşe Yılmaz', summary: `İlk sürüm ${XSS}`, boundary: true, previous: null });
    expect(b.commits[c1]!.authorTime).toBe(Date.parse('2026-01-01T10:00:00Z') / 1000);
    expect(b.lines[3]).toBe(XSS);
    expect(b.lines[5]).toBe('\tsekme\r');
    expect(b.lines[6]).toBe('emoji 🙂');
    expect(b.lines[0]).toBe('BİR');
    // the C-quoted path of a previous version comes back as the real name
    const q = await reader.blame(gitDir, c3, quoted, 10_000);
    expect(q.commits[c2]!.previous).toEqual({ oid: c1, path: quoted });
  });

  it('an empty file has no lines', async () => {
    expect(await reader.blame(gitDir, commits.at(-1)!, 'bos.txt', 10_000)).toEqual({ lines: [], commits: {}, ranges: [], originalLines: [] });
  });

  it('a blame.ignoreRevsFile in the repository config is ignored: the same result everywhere', async () => {
    const [, c2, c3] = commits as [string, string, string];
    const owners = (lines: PorcelainLine[]) => lines.map((l) => l.commit).join(',');
    const before = owners(lineByLine(gitSync(gitDir, ['blame', '--line-porcelain', c3, '--', 'src/main.ts'])));
    const dir = mkdtempSync(join(tmpdir(), 'tayyar-ignore-revs-'));
    const file = join(dir, 'ignore-revs');
    writeFileSync(file, `${c2}\n`);
    gitSync(gitDir, ['config', 'blame.ignoreRevsFile', file]);
    try {
      // git alone now gives other lines to other commits
      expect(owners(lineByLine(gitSync(gitDir, ['blame', '--line-porcelain', c3, '--', 'src/main.ts'])))).not.toBe(before);
      const b = await reader.blame(gitDir, c3, 'src/main.ts', 10_000);
      const ours = b.lines.map((_, i) => b.ranges.find((r) => r.start <= i + 1 && i + 1 < r.start + r.count)!.commit).join(',');
      expect(ours).toBe(before);
    } finally {
      gitSync(gitDir, ['config', '--unset', 'blame.ignoreRevsFile']);
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it('refuses a revision that is not an object id, stops at the time limit', async () => {
    await expect(reader.blame(gitDir, 'main', 'src/main.ts', 10_000)).rejects.toThrow();
    await expect(reader.blame(gitDir, '--output=/tmp/x', 'src/main.ts', 10_000)).rejects.toThrow();
    await expect(reader.blame(gitDir, commits.at(-1)!, 'src/main.ts', 1)).rejects.toBeInstanceOf(GitTimeoutError);
  });

  it('parses C-quoted paths and groups without a count', () => {
    expect(unquotePath('"a\\"b\\\\c\\tç\\303\\274"')).toBe('a"b\\c\tçü');
    expect(unquotePath('plain/path.txt')).toBe('plain/path.txt');
    const oid = 'c'.repeat(40);
    const out = [`${oid} 1 1 2`, 'author A', 'author-time 5', 'summary s', 'boundary', 'filename f', '\tx', `${oid} 2 2`, '\ty', ''].join('\n');
    expect(parseBlamePorcelain(out)).toEqual({
      lines: ['x', 'y'],
      commits: { [oid]: { author: 'A', authorTime: 5, summary: 's', previous: null, boundary: true } },
      ranges: [{ start: 1, count: 2, commit: oid, originalStart: 1 }],
      originalLines: [1, 2],
    });
  });
});
