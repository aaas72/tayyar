/**
 * Reads `git log -p --cc -U0 --format=%x00%H` output into the lines a push
 * adds (ADR-064 §1): commit, new path, new line number, text. Removed lines,
 * binary files and deleted files carry nothing to scan.
 *
 * Merge commits come as combined diffs (`@@@ … @@@`, one prefix column per
 * parent): a line is new only when it is added against every parent, i.e.
 * written in the merge itself (a conflict resolution). Lines taken from one
 * side were scanned with the commits that brought them.
 */
export interface AddedLine {
  commit: string;
  path: string;
  line: number;
  text: string;
}

/** `@@ -a,b +c,d @@`, or for a merge with n parents n+1 `@` and n `-` ranges */
const HUNK = /^(@{2,}) (?:-\d+(?:,\d+)? )+\+(\d+)(?:,\d+)? \1(?: |$)/;

/** Git's C-style quoting of unusual paths ("a\\303\\274.txt" → "aü.txt"). */
export function unquotePath(raw: string): string {
  if (!raw.startsWith('"') || !raw.endsWith('"')) return raw;
  const body = raw.slice(1, -1);
  const bytes: number[] = [];
  const simple: Record<string, number> = { n: 10, t: 9, r: 13, '"': 34, '\\': 92, a: 7, b: 8, f: 12, v: 11 };
  for (let i = 0; i < body.length; i++) {
    const c = body[i]!;
    if (c !== '\\') {
      bytes.push(...Buffer.from(c, 'utf8'));
      continue;
    }
    const next = body[i + 1] ?? '';
    if (/[0-7]/.test(next)) {
      bytes.push(parseInt(body.slice(i + 1, i + 4), 8));
      i += 3;
    } else {
      bytes.push(simple[next] ?? next.charCodeAt(0));
      i += 1;
    }
  }
  return Buffer.from(bytes).toString('utf8');
}

export function* addedLines(output: string): Generator<AddedLine> {
  let commit = '';
  let path: string | null = null;
  let inHunk = false;
  let next = 0;
  /** prefix columns: the number of parents in this diff */
  let cols = 1;
  for (const raw of output.split('\n')) {
    if (raw.startsWith('\0')) {
      commit = raw.slice(1).trim();
      path = null;
      inHunk = false;
    } else if (raw.startsWith('diff --git ') || raw.startsWith('diff --cc ') || raw.startsWith('diff --combined ')) {
      path = null;
      inHunk = false;
    } else if (!inHunk && raw.startsWith('+++ ')) {
      const target = unquotePath(raw.slice(4));
      path = target === '/dev/null' ? null : target.replace(/^b\//, '');
    } else if (raw.startsWith('@@')) {
      const m = HUNK.exec(raw);
      inHunk = m !== null;
      cols = m ? m[1]!.length - 1 : 1;
      next = m ? Number(m[2]) : 0;
    } else if (inHunk && raw.length >= cols && /^[ +-]+$/.test(raw.slice(0, cols))) {
      const prefix = raw.slice(0, cols);
      if (prefix.includes('-')) continue; // removed against some parent: not in the result
      if (path && !prefix.includes(' ')) yield { commit, path, line: next, text: raw.slice(cols) };
      next += 1;
    }
  }
}
