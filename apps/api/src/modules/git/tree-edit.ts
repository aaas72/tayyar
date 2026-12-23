import { GitCommandError } from './git.errors.js';
import type { GitRunner } from './git-runner.js';

/**
 * Edits a commit's tree without a worktree or index (ADR-067 §4, GIT_ENGINE
 * §7): only the directories on changed paths are read (`ls-tree -z`) and
 * written again bottom-up (`mktree -z`); new contents go in with
 * `hash-object -w --stdin`. Objects of a refused change are unreferenced
 * and pruned by gc.
 */

export type TreeChange =
  | { op: 'put'; path: string; content: Buffer; from?: string; create?: boolean }
  | { op: 'delete'; path: string };

export type TreeEditError =
  | { error: 'path_not_found'; path: string }
  | { error: 'path_exists'; path: string }
  | { error: 'path_conflict'; path: string }
  | { error: 'unsupported_entry'; path: string };

export class TreeEditFailure extends Error {
  constructor(readonly detail: TreeEditError) {
    super(detail.error);
  }
}

interface Entry {
  mode: string;
  type: 'blob' | 'tree' | 'commit';
  oid: string;
}

interface Dir {
  entries: Map<string, Entry>;
  /** loaded (and possibly changed) subdirectories */
  children: Map<string, Dir>;
  dirty: boolean;
}

const FILE_MODES = new Set(['100644', '100755']);

export class TreeEditor {
  private root: Dir | null = null;

  constructor(
    private readonly runner: GitRunner,
    private readonly gitDir: string,
    /** the tree to start from; null = empty repository */
    private readonly baseTree: string | null,
  ) {}

  /** Applies the changes in order; throws TreeEditFailure for a path that cannot change. */
  async apply(changes: TreeChange[]): Promise<void> {
    // moves first take their source away, so a later write to the source's directory sees it gone
    const modes = new Map<string, string>();
    for (const c of changes) {
      if (c.op === 'put' && c.from !== undefined && c.from !== c.path) modes.set(c.path, await this.remove(c.from));
    }
    for (const c of changes) {
      if (c.op === 'delete') await this.remove(c.path);
      else await this.write(c.path, c.content, { mode: modes.get(c.path), create: c.create === true, moved: c.from !== undefined && c.from !== c.path });
    }
  }

  /** Writes the changed trees; returns the new root tree id. */
  async writeTree(): Promise<string> {
    const root = await this.dir(null);
    return this.store(root);
  }

  private async write(path: string, content: Buffer, opts: { mode?: string; create: boolean; moved: boolean }): Promise<void> {
    const parts = path.split('/');
    const name = parts.pop()!;
    const dir = await this.walk(parts, path, true);
    const existing = dir.entries.get(name);
    if (existing) {
      if (existing.type === 'tree') throw new TreeEditFailure({ error: 'path_conflict', path });
      if (!FILE_MODES.has(existing.mode)) throw new TreeEditFailure({ error: 'unsupported_entry', path });
      if (opts.create || opts.moved) throw new TreeEditFailure({ error: 'path_exists', path });
    }
    const oid = await this.git(['hash-object', '-w', '--stdin'], content);
    dir.entries.set(name, { mode: opts.mode ?? existing?.mode ?? '100644', type: 'blob', oid });
    dir.dirty = true;
  }

  /** Removes a file; returns its mode. */
  private async remove(path: string): Promise<string> {
    const parts = path.split('/');
    const name = parts.pop()!;
    const chain = await this.chain(parts, path);
    const dir = chain[chain.length - 1]!;
    const existing = dir.entries.get(name);
    if (!existing) throw new TreeEditFailure({ error: 'path_not_found', path });
    if (existing.type === 'tree') throw new TreeEditFailure({ error: 'path_conflict', path });
    if (!FILE_MODES.has(existing.mode)) throw new TreeEditFailure({ error: 'unsupported_entry', path });
    dir.entries.delete(name);
    dir.dirty = true;
    // a directory left empty goes too (git has no empty directories)
    for (let i = chain.length - 1; i > 0 && chain[i]!.entries.size === 0; i--) {
      const parent = chain[i - 1]!;
      parent.entries.delete(parts[i - 1]!);
      parent.children.delete(parts[i - 1]!);
      parent.dirty = true;
    }
    return existing.mode;
  }

  /** The directories from the root down to `parts` (all must exist). */
  private async chain(parts: string[], path: string): Promise<Dir[]> {
    const chain = [await this.dir(null)];
    for (const part of parts) {
      const parent = chain[chain.length - 1]!;
      const entry = parent.entries.get(part);
      if (!entry) throw new TreeEditFailure({ error: 'path_not_found', path });
      if (entry.type !== 'tree') throw new TreeEditFailure({ error: 'path_conflict', path });
      chain.push(await this.child(parent, part, entry.oid));
    }
    return chain;
  }

  /** The directory at `parts`, made on the way when `create`. */
  private async walk(parts: string[], path: string, create: boolean): Promise<Dir> {
    let dir = await this.dir(null);
    for (const part of parts) {
      const entry = dir.entries.get(part);
      if (!entry) {
        if (!create) throw new TreeEditFailure({ error: 'path_not_found', path });
        const made: Dir = { entries: new Map(), children: new Map(), dirty: true };
        dir.entries.set(part, { mode: '040000', type: 'tree', oid: '' });
        dir.children.set(part, made);
        dir.dirty = true;
        dir = made;
        continue;
      }
      if (entry.type !== 'tree') throw new TreeEditFailure({ error: 'path_conflict', path });
      dir = await this.child(dir, part, entry.oid);
    }
    return dir;
  }

  private async child(parent: Dir, name: string, oid: string): Promise<Dir> {
    const loaded = parent.children.get(name);
    if (loaded) return loaded;
    const dir = await this.dir(oid);
    parent.children.set(name, dir);
    return dir;
  }

  private async dir(oid: string | null): Promise<Dir> {
    if (oid === null) {
      if (!this.root) this.root = this.baseTree ? await this.load(this.baseTree) : { entries: new Map(), children: new Map(), dirty: true };
      return this.root;
    }
    return this.load(oid);
  }

  private async load(tree: string): Promise<Dir> {
    const out = await this.git(['ls-tree', '-z', '--end-of-options', tree]);
    const entries = new Map<string, Entry>();
    for (const line of out.split('\0')) {
      if (!line) continue;
      const tab = line.indexOf('\t');
      const [mode, type, oid] = line.slice(0, tab).split(' ');
      entries.set(line.slice(tab + 1), { mode: mode!, type: type as Entry['type'], oid: oid! });
    }
    return { entries, children: new Map(), dirty: false };
  }

  private async store(dir: Dir): Promise<string> {
    for (const [name, child] of dir.children) {
      if (!child.dirty && !(await this.anyDirty(child))) continue;
      const oid = await this.store(child);
      dir.entries.set(name, { mode: '040000', type: 'tree', oid });
      dir.dirty = true;
    }
    const lines = [...dir.entries].map(([name, e]) => `${e.mode} ${e.type} ${e.oid}\t${name}\0`);
    return this.git(['mktree', '-z'], lines.join(''));
  }

  private async anyDirty(dir: Dir): Promise<boolean> {
    for (const child of dir.children.values()) if (child.dirty || (await this.anyDirty(child))) return true;
    return false;
  }

  private async git(args: string[], stdin?: Buffer | string): Promise<string> {
    const result = await this.runner.run({ args, gitDir: this.gitDir, stdin, pool: 'write' });
    if (result.exitCode !== 0) throw new GitCommandError(args[0] ?? '', result.exitCode);
    return args[0] === 'ls-tree' ? result.stdout.toString('utf8') : result.stdout.toString('utf8').trim();
  }
}
