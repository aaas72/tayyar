import { Injectable } from '@nestjs/common';
import { DIFF_LIMITS, isObjectId, type BlameCommit, type BlameRange, type Commit, type Diff } from '@tayyar/shared';
import { buildDiff } from './git-diff.js';
import { GitCommandError, GitOutputTooLargeError } from './git.errors.js';
import { GitRunner } from './git-runner.js';

export interface RefEntry {
  name: string;
  /** Commit the ref points to (annotated tags are peeled). */
  oid: string;
}

export interface RefList {
  branches: RefEntry[];
  tags: RefEntry[];
}

export interface TagEntry {
  name: string;
  /** the tag object (annotated) or the commit (lightweight): what refs/tags/<name> holds */
  refOid: string;
  commit: CommitSummary;
  annotated: boolean;
  tagger: { name: string; email: string; date: string } | null;
  /** first line of an annotated tag's message */
  subject: string;
}

export interface ResolvedRef {
  oid: string;
  kind: 'branch' | 'tag' | 'commit';
}

export interface CommitSummary {
  oid: string;
  subject: string;
  authorName: string;
  authoredAt: string;
}

export type EntryKind = 'tree' | 'blob' | 'symlink' | 'submodule';

/** A regular file of a recursive listing. */
export interface BlameResult {
  lines: string[];
  commits: Record<string, BlameCommit>;
  /** One per porcelain group: consecutive lines of one commit, consecutive in that commit too. */
  ranges: BlameRange[];
  /** Original line number of every line (1-based, same order as `lines`). */
  originalLines: number[];
}

export interface TreeFile {
  path: string;
  oid: string;
  size: number;
}

export interface TreeEntry {
  name: string;
  kind: EntryKind;
  mode: string;
  oid: string;
  /** Blob size in bytes; null for trees and submodules. */
  size: number | null;
}

/** oid, parents, author name/email/date, committer name/email/date, subject; NUL-separated (-z also ends each commit with NUL). */
const LOG_FORMAT = '%H%x00%P%x00%an%x00%ae%x00%aI%x00%cn%x00%ce%x00%cI%x00%s';
const LOG_FIELDS = 9;

const README = /^readme(?:\.(md|markdown|mdown|txt|rst|adoc))?$/i;
const README_RANK: Record<string, number> = { md: 0, markdown: 0, mdown: 0, '': 1, txt: 2, rst: 3, adoc: 3 };

/**
 * Read primitives (GIT_ENGINE_DESIGN §6). Inputs are validated by the caller
 * (GitInputValidator); here every user value still goes after
 * `--end-of-options` or `--`, and `<rev>:<path>` is never built, so a path
 * cannot be read as a revision expression.
 */
@Injectable()
export class GitReader {
  constructor(private readonly runner: GitRunner) {}

  async listRefs(gitDir: string): Promise<RefList> {
    const out = await this.git(gitDir, [
      'for-each-ref',
      '--sort=refname',
      '--format=%(refname)%00%(objectname)%00%(*objectname)',
      'refs/heads',
      'refs/tags',
    ]);
    const refs: RefList = { branches: [], tags: [] };
    for (const line of out.toString('utf8').split('\n')) {
      if (!line) continue;
      const [ref = '', oid = '', peeled = ''] = line.split('\0');
      if (ref.startsWith('refs/heads/')) refs.branches.push({ name: ref.slice('refs/heads/'.length), oid });
      else if (ref.startsWith('refs/tags/')) refs.tags.push({ name: ref.slice('refs/tags/'.length), oid: peeled || oid });
    }
    return refs;
  }

  /**
   * Tags, newest first (tagger date, or commit date for lightweight tags),
   * with the commit they point to. Tags of trees, blobs or other tags are
   * left out: they cannot be browsed, released or archived.
   */
  async listTags(gitDir: string): Promise<TagEntry[]> {
    const fields = [
      '%(refname)',
      '%(objecttype)',
      '%(objectname)',
      '%(*objecttype)',
      '%(*objectname)',
      '%(taggername)',
      '%(taggeremail:trim)',
      '%(taggerdate:iso-strict)',
      '%(contents:subject)',
      '%(*contents:subject)',
      '%(authorname)',
      '%(*authorname)',
      '%(authordate:iso-strict)',
      '%(*authordate:iso-strict)',
    ];
    const out = await this.git(gitDir, ['for-each-ref', '--sort=-creatordate', `--format=${fields.join('%00')}%00`, 'refs/tags']);
    const tags: TagEntry[] = [];
    for (const record of out.toString('utf8').split('\0\n')) {
      const [ref = '', type = '', oid = '', peeledType = '', peeled = '', taggerName = '', taggerEmail = '', taggerDate = '', subject = '', peeledSubject = '', author = '', peeledAuthor = '', date = '', peeledDate = ''] =
        record.split('\0');
      if (!ref.startsWith('refs/tags/')) continue;
      const name = ref.slice('refs/tags/'.length);
      if (type === 'commit') {
        tags.push({ name, refOid: oid, annotated: false, tagger: null, subject: '', commit: { oid, subject, authorName: author, authoredAt: date } });
      } else if (type === 'tag' && peeledType === 'commit') {
        tags.push({
          name,
          refOid: oid,
          annotated: true,
          tagger: taggerName || taggerEmail ? { name: taggerName, email: taggerEmail, date: taggerDate } : null,
          subject,
          commit: { oid: peeled, subject: peeledSubject, authorName: peeledAuthor, authoredAt: peeledDate },
        });
      }
    }
    return tags;
  }

  /** What refs/tags/<name> holds (tag object or commit), or null. Not peeled. */
  async tagRefOid(gitDir: string, name: string): Promise<string | null> {
    const result = await this.runner.run({ args: ['rev-parse', '--verify', '--quiet', '--end-of-options', `refs/tags/${name}`], gitDir });
    return result.exitCode === 0 ? result.stdout.toString('utf8').trim() : null;
  }

  /** Commit a tag points to (peeled), or null. */
  async tagCommit(gitDir: string, name: string): Promise<string | null> {
    const result = await this.runner.run({ args: ['rev-parse', '--verify', '--quiet', '--end-of-options', `refs/tags/${name}^{commit}`], gitDir });
    return result.exitCode === 0 ? result.stdout.toString('utf8').trim() : null;
  }

  /** Branches with their latest commit, newest first. */
  async listBranches(gitDir: string): Promise<Array<{ name: string; commit: CommitSummary }>> {
    const out = await this.git(gitDir, [
      'for-each-ref',
      '--sort=-committerdate',
      '--format=%(refname)%00%(objectname)%00%(contents:subject)%00%(authorname)%00%(authordate:iso-strict)%00',
      'refs/heads',
    ]);
    const branches: Array<{ name: string; commit: CommitSummary }> = [];
    for (const record of out.toString('utf8').split('\0\n')) {
      const [ref = '', oid = '', subject = '', authorName = '', authoredAt = ''] = record.split('\0');
      if (!ref.startsWith('refs/heads/')) continue;
      branches.push({ name: ref.slice('refs/heads/'.length), commit: { oid, subject, authorName, authoredAt } });
    }
    return branches;
  }

  /** Commit a branch points to, or null. */
  async branchOid(gitDir: string, branch: string): Promise<string | null> {
    const result = await this.runner.run({ args: ['rev-parse', '--verify', '--quiet', '--end-of-options', `refs/heads/${branch}^{commit}`], gitDir });
    return result.exitCode === 0 ? result.stdout.toString('utf8').trim() : null;
  }

  /** Commit `refs/pull/<n>/head` points to, or null (ADR-042 §3). */
  async pullRefOid(gitDir: string, number: number): Promise<string | null> {
    if (!Number.isSafeInteger(number) || number < 1) return null;
    const result = await this.runner.run({ args: ['rev-parse', '--verify', '--quiet', '--end-of-options', `refs/pull/${number}/head^{commit}`], gitDir });
    return result.exitCode === 0 ? result.stdout.toString('utf8').trim() : null;
  }

  /** Branch first, then tag, or a full object id; must name a commit. null = not found. */
  async resolve(gitDir: string, ref: string): Promise<ResolvedRef | null> {
    const candidates: Array<[string, ResolvedRef['kind']]> = isObjectId(ref)
      ? [[ref, 'commit']]
      : [
          [`refs/heads/${ref}`, 'branch'],
          [`refs/tags/${ref}`, 'tag'],
        ];
    for (const [name, kind] of candidates) {
      const result = await this.runner.run({
        args: ['rev-parse', '--verify', '--quiet', '--end-of-options', `${name}^{commit}`],
        gitDir,
      });
      if (result.exitCode === 0) return { oid: result.stdout.toString('utf8').trim(), kind };
    }
    return null;
  }

  async commitSummary(gitDir: string, commit: string): Promise<CommitSummary> {
    const out = await this.git(gitDir, ['log', '-1', '-z', '--no-color', '--format=%H%x00%s%x00%an%x00%aI', '--end-of-options', commit]);
    const [oid = '', subject = '', authorName = '', authoredAt = ''] = out.toString('utf8').split('\0');
    return { oid, subject, authorName, authoredAt };
  }

  /** The entry at `path` in `commit` ("" = the root tree), or null. */
  async entryAt(gitDir: string, commit: string, path: string): Promise<TreeEntry | null> {
    if (path === '') {
      const oid = (await this.git(gitDir, ['rev-parse', '--verify', '--end-of-options', `${commit}^{tree}`])).toString('utf8').trim();
      return { name: '', kind: 'tree', mode: '040000', oid, size: null };
    }
    const out = await this.git(gitDir, ['ls-tree', '-z', '--long', '--end-of-options', commit, '--', path]);
    // Literal pathspecs: the only possible match is the exact path.
    const entry = parseTree(out).find((e) => e.name === path);
    return entry ?? null;
  }

  async listTree(gitDir: string, tree: string): Promise<TreeEntry[]> {
    const out = await this.git(gitDir, ['ls-tree', '-z', '--long', '--end-of-options', tree]);
    return parseTree(out).sort((a, b) => kindOrder(a) - kindOrder(b) || (a.name < b.name ? -1 : a.name > b.name ? 1 : 0));
  }

  async blobSize(gitDir: string, oid: string): Promise<number> {
    return Number((await this.git(gitDir, ['cat-file', '-s', oid])).toString('utf8').trim());
  }

  /**
   * `git blame --porcelain` of `path` at `commit` (a resolved object id, never a
   * user's ref: blame takes no `--` after `--end-of-options`). An empty
   * `--ignore-revs-file=` drops any ignore list from the repository config (an
   * empty `-c blame.ignoreRevsFile=` does not). GitTimeoutError past `timeoutMs`
   * (ADR-069 §2–3).
   */
  async blame(gitDir: string, commit: string, path: string, timeoutMs: number): Promise<BlameResult> {
    if (!isObjectId(commit)) throw new GitCommandError('blame', -1);
    const result = await this.runner.run({ args: ['blame', '--porcelain', '--no-textconv', '--ignore-revs-file=', commit, '--', path], gitDir, timeoutMs, maxOutputBytes: 64 * 1024 * 1024 });
    if (result.exitCode !== 0) throw new GitCommandError('blame', result.exitCode);
    return parseBlamePorcelain(result.stdout.toString('utf8'));
  }

  /** Blob bytes; GitOutputTooLargeError past `maxBytes`. Call blobSize() first to avoid it. */
  async readBlob(gitDir: string, oid: string, maxBytes: number): Promise<Buffer> {
    return this.git(gitDir, ['cat-file', 'blob', oid], maxBytes);
  }

  /**
   * Commits reachable from `revs` (commit ids; `^<id>` excludes), newest
   * first, optionally touching `path` (literal pathspec).
   */
  async log(gitDir: string, revs: string[], opts: { path?: string; skip?: number; limit: number; noMerges?: boolean }): Promise<Commit[]> {
    const args = ['log', '-z', '--no-color', `--format=${LOG_FORMAT}`, `--max-count=${opts.limit}`, `--skip=${opts.skip ?? 0}`];
    if (opts.noMerges) args.push('--no-merges');
    args.push('--end-of-options', ...revs);
    if (opts.path) args.push('--', opts.path);
    const fields = (await this.git(gitDir, args)).toString('utf8').split('\0');
    const commits: Commit[] = [];
    for (let i = 0; i + LOG_FIELDS <= fields.length; i += LOG_FIELDS) {
      const [oid = '', parents = '', authorName = '', authorEmail = '', authoredAt = '', committerName = '', committerEmail = '', committedAt = '', subject = ''] = fields.slice(i, i + LOG_FIELDS);
      if (!oid) break;
      commits.push({ oid, parents: parents ? parents.split(' ') : [], subject, authorName, authorEmail, authoredAt, committerName, committerEmail, committedAt });
    }
    return commits;
  }

  /**
   * Author name and e-mail of the newest `limit` commits reachable from
   * `commit` (contributors, ADR-079), newest first.
   */
  async authors(gitDir: string, commit: string, limit: number): Promise<Array<{ name: string; email: string }>> {
    const out = await this.git(gitDir, ['log', '-z', '--no-color', '--format=%an%x00%ae', `--max-count=${limit}`, '--end-of-options', commit], 64 * 1024 * 1024);
    const fields = out.toString('utf8').split('\0');
    const authors: Array<{ name: string; email: string }> = [];
    for (let i = 0; i + 2 <= fields.length; i += 2) {
      const [name = '', email = ''] = fields.slice(i, i + 2);
      if (!name && !email) break;
      authors.push({ name, email });
    }
    return authors;
  }

  /** Commit ids reachable from `revs` (`^<id>` excludes), newest first, at most `limit`. */
  async revList(gitDir: string, revs: string[], opts: { limit: number; noMerges?: boolean }): Promise<string[]> {
    const args = ['rev-list', `--max-count=${opts.limit}`];
    if (opts.noMerges) args.push('--no-merges');
    const out = await this.git(gitDir, [...args, '--end-of-options', ...revs]);
    return out.toString('utf8').split('\n').filter(Boolean);
  }

  /** Full message of a commit. */
  async message(gitDir: string, oid: string): Promise<string> {
    return (await this.git(gitDir, ['log', '-1', '--no-color', '--format=%B', '--end-of-options', oid])).toString('utf8').replace(/\n+$/, '');
  }

  /** A full or abbreviated commit id → the full id, or null (unknown, ambiguous or not a commit). */
  async commitId(gitDir: string, prefix: string): Promise<string | null> {
    const result = await this.runner.run({ args: ['rev-parse', '--verify', '--quiet', '--end-of-options', `${prefix}^{commit}`], gitDir });
    const oid = result.stdout.toString('utf8').trim();
    // A branch or tag that happens to look like hex must not be taken for an id.
    return result.exitCode === 0 && oid.startsWith(prefix) ? oid : null;
  }

  async mergeBase(gitDir: string, a: string, b: string): Promise<string | null> {
    const result = await this.runner.run({ args: ['merge-base', '--end-of-options', a, b], gitDir });
    if (result.exitCode === 1) return null;
    if (result.exitCode !== 0) throw new GitCommandError('merge-base', result.exitCode);
    return result.stdout.toString('utf8').trim();
  }

  /** true when `ancestor` is reachable from `descendant` (also when they are equal). */
  async isAncestor(gitDir: string, ancestor: string, descendant: string): Promise<boolean> {
    const result = await this.runner.run({ args: ['merge-base', '--is-ancestor', '--end-of-options', ancestor, descendant], gitDir });
    if (result.exitCode === 0) return true;
    if (result.exitCode === 1) return false;
    throw new GitCommandError('merge-base', result.exitCode);
  }

  /** Commits only in `head` (ahead) and only in `base` (behind). */
  async aheadBehind(gitDir: string, base: string, head: string): Promise<{ ahead: number; behind: number }> {
    const out = (await this.git(gitDir, ['rev-list', '--left-right', '--count', '--end-of-options', `${base}...${head}`])).toString('utf8').trim();
    const [behind = '0', ahead = '0'] = out.split('\t');
    return { ahead: Number(ahead), behind: Number(behind) };
  }

  /**
   * Diff between two commits (or the empty tree), with renames, within
   * DIFF_LIMITS. External diff programs and textconv filters never run
   * (`.gitattributes` cannot start a process).
   */
  async diff(gitDir: string, from: string, to: string): Promise<Diff> {
    const common = ['--no-color', '--no-ext-diff', '--no-textconv', '--find-renames', '--end-of-options', from, to];
    const raw = await this.git(gitDir, ['diff', '--raw', '-z', '--no-abbrev', ...common]);
    const numstat = await this.git(gitDir, ['diff', '--numstat', '-z', ...common]);
    let patch: string | null;
    try {
      patch = (await this.git(gitDir, ['diff', '--unified=3', ...common], DIFF_LIMITS.bytes)).toString('utf8');
    } catch (error) {
      if (!(error instanceof GitOutputTooLargeError)) throw error;
      patch = null;
    }
    return buildDiff(raw, numstat, patch);
  }

  /**
   * -U0 diff of one file between two commits, for moving line comments
   * (ADR-043 §11). Renames are not followed: a renamed or deleted file is
   * `gone`, like a binary one (no line ranges). The patch is small: no
   * context lines, capped at 1 MiB (past it the file counts as gone).
   */
  async fileChanges(gitDir: string, from: string, to: string, path: string): Promise<{ gone: boolean; patch: string }> {
    let out: Buffer;
    try {
      out = await this.git(
        gitDir,
        ['diff', '--unified=0', '--no-color', '--no-ext-diff', '--no-textconv', '--no-renames', '--end-of-options', from, to, '--', path],
        1024 * 1024,
      );
    } catch (error) {
      if (error instanceof GitOutputTooLargeError) return { gone: true, patch: '' };
      throw error;
    }
    const patch = out.toString('utf8');
    const gone = /^(\+\+\+ \/dev\/null|deleted file mode |Binary files )/m.test(patch);
    return { gone, patch };
  }

  /**
   * Paths that differ between two commits, for code owners (ADR-073 §3):
   * renames are not followed, so a moved file gives its old and its new
   * path. At most `max` paths; past it (or past the output cap) truncated.
   */
  async changedPaths(gitDir: string, from: string, to: string, max: number): Promise<{ paths: string[]; truncated: boolean }> {
    let out: Buffer;
    try {
      out = await this.git(gitDir, ['diff', '--name-only', '-z', '--no-renames', '--no-ext-diff', '--no-textconv', '--end-of-options', from, to], 8 * 1024 * 1024);
    } catch (error) {
      if (error instanceof GitOutputTooLargeError) return { paths: [], truncated: true };
      throw error;
    }
    const paths = out.toString('utf8').split('\0').filter((p) => p !== '');
    return paths.length > max ? { paths: paths.slice(0, max), truncated: true } : { paths, truncated: false };
  }

  /**
   * Every file of a commit, recursively (code search, ADR-068 §3): regular
   * files only (symlinks and submodules are left out), with blob sizes.
   */
  async treeFiles(gitDir: string, commit: string, maxOutputBytes = 64 * 1024 * 1024): Promise<TreeFile[]> {
    const out = await this.git(gitDir, ['ls-tree', '-r', '-z', '--long', '--end-of-options', commit], maxOutputBytes);
    return parseTree(out)
      .filter((e) => e.kind === 'blob')
      .map((e) => ({ path: e.name, oid: e.oid, size: e.size ?? 0 }));
  }

  /** Paths of a commit's files, recursively (go to file, ADR-068 §8); at most `max`. */
  async treePaths(gitDir: string, commit: string, max: number): Promise<{ paths: string[]; truncated: boolean }> {
    const out = await this.git(gitDir, ['ls-tree', '-r', '-z', '--name-only', '--end-of-options', commit], 64 * 1024 * 1024);
    const all = out.toString('utf8').split('\0').filter((p) => p.length > 0);
    return { paths: all.slice(0, max), truncated: all.length > max };
  }

  /** Sizes of blobs (`cat-file --batch-check`); a missing object is left out. */
  async blobSizes(gitDir: string, oids: readonly string[]): Promise<Map<string, number>> {
    const sizes = new Map<string, number>();
    if (oids.length === 0) return sizes;
    const result = await this.runner.run({ args: ['cat-file', '--batch-check'], gitDir, stdin: oids.join('\n') + '\n', maxOutputBytes: oids.length * 100 + 1024 });
    if (result.exitCode !== 0) throw new GitCommandError('cat-file', result.exitCode);
    for (const line of result.stdout.toString('utf8').split('\n')) {
      const [oid = '', type = '', size = ''] = line.split(' ');
      if (type === 'blob') sizes.set(oid, Number(size));
    }
    return sizes;
  }

  /**
   * Several blobs in one process (`cat-file --batch`). The caller keeps the
   * sum of their sizes bounded; output past `maxBytes` fails.
   */
  async readBlobs(gitDir: string, oids: readonly string[], maxBytes: number): Promise<Map<string, Buffer>> {
    const blobs = new Map<string, Buffer>();
    if (oids.length === 0) return blobs;
    const result = await this.runner.run({ args: ['cat-file', '--batch'], gitDir, stdin: oids.join('\n') + '\n', maxOutputBytes: maxBytes + oids.length * 100 });
    if (result.exitCode !== 0) throw new GitCommandError('cat-file', result.exitCode);
    const out = result.stdout;
    let at = 0;
    while (at < out.length) {
      const nl = out.indexOf(0x0a, at);
      if (nl < 0) break;
      const [oid = '', type = '', size = ''] = out.subarray(at, nl).toString('utf8').split(' ');
      if (type === 'missing' || size === '') {
        at = nl + 1;
        continue;
      }
      const length = Number(size);
      if (type === 'blob') blobs.set(oid, out.subarray(nl + 1, nl + 1 + length));
      at = nl + 1 + length + 1;
    }
    return blobs;
  }

  private async git(gitDir: string, args: string[], maxOutputBytes?: number): Promise<Buffer> {
    const result = await this.runner.run({ args, gitDir, maxOutputBytes });
    if (result.exitCode !== 0) throw new GitCommandError(args[0] ?? '', result.exitCode);
    return result.stdout;
  }
}

/** README of a directory listing: Markdown first, then plain, then other formats. */
export function findReadme(entries: readonly TreeEntry[]): TreeEntry | null {
  let best: TreeEntry | null = null;
  let bestRank = Infinity;
  for (const entry of entries) {
    if (entry.kind !== 'blob') continue;
    const match = README.exec(entry.name);
    if (!match) continue;
    const rank = README_RANK[(match[1] ?? '').toLowerCase()] ?? 9;
    if (rank < bestRank) {
      best = entry;
      bestRank = rank;
    }
  }
  return best;
}

export const isMarkdownName = (name: string): boolean => /\.(md|markdown|mdown)$/i.test(name);

function kindOrder(e: TreeEntry): number {
  return e.kind === 'tree' ? 0 : e.kind === 'submodule' ? 1 : 2;
}

/** `ls-tree -z --long`: "<mode> SP <type> SP <oid> SP+ <size> TAB <path> NUL". */
function parseTree(out: Buffer): TreeEntry[] {
  const entries: TreeEntry[] = [];
  for (const record of out.toString('utf8').split('\0')) {
    if (!record) continue;
    const tab = record.indexOf('\t');
    const [mode = '', type = '', oid = '', size = '-'] = record.slice(0, tab).split(/ +/);
    const name = record.slice(tab + 1);
    const kind: EntryKind = type === 'tree' ? 'tree' : type === 'commit' ? 'submodule' : mode === '120000' ? 'symlink' : 'blob';
    entries.push({ name, kind, mode, oid, size: size === '-' ? null : Number(size) });
  }
  return entries;
}

/** A path as git prints it: plain, or C-quoted ("…" with \\ escapes and octal bytes). */
export function unquotePath(raw: string): string {
  if (!raw.startsWith('"') || !raw.endsWith('"') || raw.length < 2) return raw;
  const body = raw.slice(1, -1);
  const bytes: number[] = [];
  const named: Record<string, number> = { a: 7, b: 8, t: 9, n: 10, v: 11, f: 12, r: 13, '"': 34, '\\': 92 };
  for (let i = 0; i < body.length; i++) {
    const c = String.fromCodePoint(body.codePointAt(i)!);
    if (c !== '\\') {
      bytes.push(...Buffer.from(c, 'utf8'));
      i += c.length - 1;
      continue;
    }
    const next = body[i + 1] ?? '';
    if (/[0-7]/.test(next)) {
      bytes.push(parseInt(body.slice(i + 1, i + 4), 8));
      i += 3;
    } else {
      bytes.push(named[next] ?? next.charCodeAt(0));
      i += 1;
    }
  }
  return Buffer.from(bytes).toString('utf8');
}

/**
 * `git blame --porcelain`: a header `<oid> <orig> <final> [<count>]` per line
 * (the count starts a group), the commit's fields the first time it appears,
 * `filename` at each group, then the line after a TAB.
 */
export function parseBlamePorcelain(out: string): BlameResult {
  const lines: string[] = [];
  const originalLines: number[] = [];
  const commits: Record<string, BlameCommit> = {};
  const ranges: BlameRange[] = [];
  let current: BlameCommit | null = null;
  let oid = '';
  const rows = out.split('\n');
  for (let i = 0; i < rows.length; i++) {
    const row = rows[i]!;
    if (row.startsWith('\t')) {
      lines.push(lines.length === 0 ? row.slice(1).replace(/^\uFEFF/, '') : row.slice(1));
      continue;
    }
    const header = /^([0-9a-f]{40,64}) (\d+) (\d+)(?: (\d+))?$/.exec(row);
    if (header) {
      oid = header[1]!;
      const original = Number(header[2]);
      const final = Number(header[3]);
      originalLines.push(original);
      if (header[4] !== undefined) ranges.push({ start: final, count: Number(header[4]), commit: oid, originalStart: original });
      current = commits[oid] ?? null;
      if (!current) {
        current = { author: '', authorTime: 0, summary: '', previous: null, boundary: false };
        commits[oid] = current;
      }
      continue;
    }
    if (!current || row === '') continue;
    const space = row.indexOf(' ');
    const key = space < 0 ? row : row.slice(0, space);
    const value = space < 0 ? '' : row.slice(space + 1);
    if (key === 'author') current.author = value;
    else if (key === 'author-time') current.authorTime = Number(value);
    else if (key === 'summary') current.summary = value;
    else if (key === 'boundary') current.boundary = true;
    else if (key === 'previous') {
      const at = value.indexOf(' ');
      current.previous = { oid: value.slice(0, at), path: unquotePath(value.slice(at + 1)) };
    }
  }
  return { lines, commits, ranges, originalLines };
}
