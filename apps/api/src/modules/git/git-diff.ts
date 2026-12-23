import { DIFF_LIMITS, type Diff, type DiffFile, type DiffFileStatus, type DiffHunk, type DiffLine } from '@tayyar/shared';

/**
 * Pure parsing of `git diff` output (ADR-040 §12). Three outputs of the same
 * diff, in the same order: `--raw -z` (status, modes, paths verbatim),
 * `--numstat -z` (line counts, binary) and the patch. A type change (file ↔
 * symlink) is one raw record but two patch sections (deletion + creation).
 * Paths never come from the patch text, where git may quote them.
 */

export interface RawEntry {
  status: DiffFileStatus;
  oldMode: string;
  newMode: string;
  oldPath: string | null;
  newPath: string | null;
  similarity: number | null;
}

interface NumstatEntry {
  additions: number;
  deletions: number;
  binary: boolean;
}

const STATUS: Record<string, DiffFileStatus> = { A: 'added', D: 'deleted', M: 'modified', R: 'renamed', C: 'copied', T: 'type_changed' };
const NO_MODE = '000000';

export function parseRaw(out: Buffer): RawEntry[] {
  const parts = out.toString('utf8').split('\0');
  const entries: RawEntry[] = [];
  for (let i = 0; i < parts.length; ) {
    const head = parts[i++] ?? '';
    if (!head.startsWith(':')) continue;
    const [oldMode = NO_MODE, newMode = NO_MODE, , , code = ''] = head.slice(1).split(' ');
    const letter = code.charAt(0);
    const status = STATUS[letter];
    if (!status) throw new Error(`unexpected diff status ${code}`);
    const similarity = letter === 'R' || letter === 'C' ? Number(code.slice(1)) || 0 : null;
    if (letter === 'R' || letter === 'C') {
      const from = parts[i++] ?? '';
      const to = parts[i++] ?? '';
      entries.push({ status, oldMode, newMode, oldPath: from, newPath: to, similarity });
    } else {
      const path = parts[i++] ?? '';
      entries.push({
        status,
        oldMode,
        newMode,
        oldPath: status === 'added' ? null : path,
        newPath: status === 'deleted' ? null : path,
        similarity,
      });
    }
  }
  return entries;
}

export function parseNumstat(out: Buffer): NumstatEntry[] {
  const parts = out.toString('utf8').split('\0');
  const entries: NumstatEntry[] = [];
  for (let i = 0; i < parts.length; ) {
    const record = parts[i++] ?? '';
    if (!record) continue;
    const [added = '', deleted = '', path = ''] = record.split('\t');
    // A rename/copy has an empty path here, followed by the two paths.
    if (path === '' && record.endsWith('\t')) i += 2;
    const binary = added === '-' && deleted === '-';
    entries.push({ additions: binary ? 0 : Number(added), deletions: binary ? 0 : Number(deleted), binary });
  }
  return entries;
}

/** Patch text → one section per `diff --git` header. Content lines are prefixed, so a header cannot appear inside them. */
export function splitPatch(patch: string): string[] {
  if (!patch) return [];
  const sections = patch.split(/^(?=diff --git )/m);
  return sections.filter((s) => s.startsWith('diff --git '));
}

const HUNK = /^@@ -(\d+)(?:,\d+)? \+(\d+)(?:,\d+)? @@/;

export function parseHunks(section: string): DiffHunk[] {
  const lines = section.split('\n');
  if (lines.at(-1) === '') lines.pop();
  const hunks: DiffHunk[] = [];
  let current: DiffHunk | null = null;
  let oldLine = 0;
  let newLine = 0;
  for (const line of lines) {
    const header = HUNK.exec(line);
    if (header) {
      current = { header: line, lines: [] };
      hunks.push(current);
      oldLine = Number(header[1]);
      newLine = Number(header[2]);
      continue;
    }
    if (!current) continue; // file header lines (index, ---, +++, mode, rename)
    const marker = line.charAt(0);
    const text = line.slice(1);
    let entry: DiffLine;
    if (marker === '+') entry = { kind: 'add', oldLine: null, newLine: newLine++, text };
    else if (marker === '-') entry = { kind: 'delete', oldLine: oldLine++, newLine: null, text };
    else if (marker === '\\') entry = { kind: 'no-newline', oldLine: null, newLine: null, text: line.slice(2) };
    else entry = { kind: 'context', oldLine: oldLine++, newLine: newLine++, text };
    current.lines.push(entry);
  }
  return hunks;
}

const changedLines = (hunks: DiffHunk[]) => hunks.reduce((n, h) => n + h.lines.length, 0);

/**
 * Builds the response: at most `limits.files` files; once `limits.lines`
 * rendered lines are reached, later files are collapsed. `patch` null = the
 * patch was larger than `limits.bytes` (every file collapsed 'too_large'),
 * or did not line up with the raw output.
 */
export function buildDiff(
  rawOut: Buffer,
  numstatOut: Buffer,
  patch: string | null,
  limits: { files: number; lines: number } = DIFF_LIMITS,
): Diff {
  const raw = parseRaw(rawOut);
  const stats = parseNumstat(numstatOut);
  if (stats.length !== raw.length) throw new Error('diff outputs do not line up');
  const sections = patch === null ? null : splitPatch(patch);
  const needed = raw.reduce((n, e) => n + (e.status === 'type_changed' ? 2 : 1), 0);
  const usable = sections !== null && sections.length === needed;

  const files: DiffFile[] = [];
  let section = 0;
  let rendered = 0;
  let overLines = false;
  for (let i = 0; i < raw.length; i++) {
    const entry = raw[i]!;
    const stat = stats[i]!;
    const own = entry.status === 'type_changed' ? 2 : 1;
    const text = usable ? sections.slice(section, section + own).join('') : '';
    section += own;
    if (i >= limits.files) continue;

    let hunks: DiffHunk[] = [];
    let collapsed: DiffFile['collapsed'] = null;
    if (stat.binary) collapsed = 'binary';
    else if (!usable) collapsed = 'too_large';
    else {
      hunks = parseHunks(text);
      const count = changedLines(hunks);
      if (overLines || rendered + count > limits.lines) {
        overLines = true;
        hunks = [];
        collapsed = 'too_many_lines';
      } else {
        rendered += count;
      }
    }
    files.push({ ...entry, additions: stat.additions, deletions: stat.deletions, binary: stat.binary, hunks, collapsed });
  }
  return {
    files,
    fileCount: raw.length,
    additions: stats.reduce((n, s) => n + s.additions, 0),
    deletions: stats.reduce((n, s) => n + s.deletions, 0),
    truncated: raw.length > limits.files,
  };
}

/** The empty tree, as the "parent" of a root commit. */
export function emptyTree(oidLength: number): string {
  return oidLength === 64 ? '6ef19b41225c5369f1c104d45d8d85efa9b057b53b14b4b9b939dd74decc5321' : '4b825dc642cb6eb9a060e54bf8d69288fbee4904';
}
