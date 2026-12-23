import { join } from 'node:path';
import { Inject, Injectable } from '@nestjs/common';
import { APP_CONFIG } from '../../core/config/config.module.js';
import type { AppConfig } from '../../core/config/env.js';
import { GitCommandError, GitError } from './git.errors.js';
import { GitRunner } from './git-runner.js';
import { TreeEditor, type TreeChange } from './tree-edit.js';

export interface GitIdentity {
  name: string;
  email: string;
}

export interface InitialFile {
  /** A single path component: no "/", NUL, tab or line break. */
  name: string;
  content: string;
}

/** git strips these from identities anyway; removing them keeps the result predictable. */
const identityPart = (value: string) => value.replace(/[<>\0\n\r]/g, '').trim();

export type TemplateCopyResult = { ok: true; commit: string } | { ok: false; reason: 'empty' | 'too_large' };
/** Object ids of one tree; 64 MB is about 1.5 million objects. */
const TEMPLATE_LIST_MAX = 64 * 1024 * 1024;
const TEMPLATE_PACK_TIMEOUT_MS = 45_000;

const PULL_REF = /^refs\/pull\/[1-9][0-9]{0,9}\/head$/;

export const pullRef = (number: number): string => `refs/pull/${number}/head`;

/**
 * Low-level writes on bare repositories, without a worktree (GIT_ENGINE §7).
 * Phase 4 writes the optional initial commit (ADR-039 §1), Phase 5 branch
 * refs and HEAD, Phase 6 merges, Phase 8 annotated tags (ADR-044 §3),
 * Phase 14 the first commit of a repository made from a template (ADR-065),
 * Phase 16 commits of files edited or uploaded in the browser (ADR-067).
 */
@Injectable()
export class GitWriter {
  constructor(
    private readonly runner: GitRunner,
    @Inject(APP_CONFIG) private readonly config: AppConfig,
  ) {}

  /** hash-object → mktree → commit-tree → update-ref (CAS against "does not exist"). Returns the commit id. */
  async initialCommit(
    gitDir: string,
    opts: { branch: string; files: InitialFile[]; message: string; author: GitIdentity; date: Date },
  ): Promise<string> {
    const entries: string[] = [];
    for (const file of opts.files) {
      if (!file.name || /[/\0\t\n]/.test(file.name)) throw new GitError('invalid file name');
      const blob = await this.git(gitDir, ['hash-object', '-w', '--stdin'], file.content);
      entries.push(`100644 blob ${blob}\t${file.name}\0`);
    }
    const tree = await this.git(gitDir, ['mktree', '-z'], entries.join(''));
    const when = opts.date.toISOString();
    const commit = await this.git(gitDir, ['commit-tree', '-m', opts.message, tree], undefined, {
      GIT_AUTHOR_NAME: identityPart(opts.author.name),
      GIT_AUTHOR_EMAIL: identityPart(opts.author.email),
      GIT_AUTHOR_DATE: when,
      GIT_COMMITTER_NAME: identityPart(this.config.GIT_COMMITTER_NAME),
      GIT_COMMITTER_EMAIL: identityPart(this.config.GIT_COMMITTER_EMAIL),
      GIT_COMMITTER_DATE: when,
    });
    await this.git(gitDir, ['update-ref', `refs/heads/${opts.branch}`, commit, '0'.repeat(commit.length)]);
    return commit;
  }

  /**
   * A new repository from a template (ADR-065 §4): only the objects of the
   * template branch's current tree are packed into `gitDir` (no history, so
   * files deleted in the template's past never arrive), then one parentless
   * commit and the branch (create only). `gitDir` is the new repository
   * under tmp/, `templateDir` the template; both come from RepoStorage.
   */
  async commitFromTemplate(
    gitDir: string,
    templateDir: string,
    opts: { templateBranch: string; branch: string; message: string; author: GitIdentity; date: Date; maxBytes: number },
  ): Promise<TemplateCopyResult> {
    const resolved = await this.runner.run({
      args: ['rev-parse', '--verify', '--quiet', '--end-of-options', `refs/heads/${opts.templateBranch}^{tree}`],
      gitDir: templateDir,
    });
    const tree = resolved.stdout.toString('utf8').trim();
    if (resolved.exitCode !== 0 || !/^[0-9a-f]{40,64}$/.test(tree)) return { ok: false, reason: 'empty' };
    const usage = await this.read(templateDir, ['rev-list', '--objects', '--disk-usage', '--end-of-options', tree]);
    if (Number(usage) > opts.maxBytes) return { ok: false, reason: 'too_large' };
    const objects = await this.read(templateDir, ['rev-list', '--objects', '--no-object-names', '--end-of-options', tree], TEMPLATE_LIST_MAX);
    const packed = await this.runner.run({
      args: ['pack-objects', '-q', join(gitDir, 'objects', 'pack', 'pack')],
      gitDir: templateDir,
      stdin: `${objects}\n`,
      pool: 'write',
      timeoutMs: TEMPLATE_PACK_TIMEOUT_MS,
    });
    if (packed.exitCode !== 0) throw new GitCommandError('pack-objects', packed.exitCode);
    const commit = await this.commitTree(gitDir, { tree, parents: [], message: opts.message, author: opts.author, date: opts.date });
    await this.git(gitDir, ['update-ref', `refs/heads/${opts.branch}`, commit, '0'.repeat(commit.length)]);
    return { ok: true, commit };
  }

  /**
   * A commit of browser changes (ADR-067 §4) on `parent` (null = empty
   * repository, no parent): changed trees bottom-up, then commit-tree. No
   * ref moves here. `unchanged`: the tree is the parent's (nothing to commit).
   * Throws TreeEditFailure for a path that cannot change.
   */
  async commitChanges(
    gitDir: string,
    opts: { parent: string | null; changes: TreeChange[]; message: string; author: GitIdentity; date: Date },
  ): Promise<{ commit: string; tree: string; unchanged: boolean }> {
    const baseTree = opts.parent ? await this.git(gitDir, ['rev-parse', '--verify', '--end-of-options', `${opts.parent}^{tree}`]) : null;
    const editor = new TreeEditor(this.runner, gitDir, baseTree);
    await editor.apply(opts.changes);
    const tree = await editor.writeTree();
    if (tree === baseTree) return { commit: '', tree, unchanged: true };
    const commit = await this.commitTree(gitDir, { tree, parents: opts.parent ? [opts.parent] : [], message: opts.message, author: opts.author, date: opts.date });
    return { commit, tree, unchanged: false };
  }

  /**
   * Compare-and-swap ref update (GIT_ENGINE §7): `expectedOid` all zeros =
   * create only, `newOid` null = delete. false = the ref was not at
   * `expectedOid` (or a name conflict), nothing changed. Only branches, tags
   * and pull request heads (`refs/pull/<n>/head`, ADR-042 §3).
   */
  async updateRef(gitDir: string, ref: string, newOid: string | null, expectedOid: string): Promise<boolean> {
    if (!/^refs\/(heads|tags)\//.test(ref) && !PULL_REF.test(ref)) throw new GitError('invalid ref');
    const args = newOid === null ? ['update-ref', '-d', ref, expectedOid] : ['update-ref', ref, newOid, expectedOid];
    const result = await this.runner.run({ args, gitDir, pool: 'write' });
    return result.exitCode === 0;
  }

  /**
   * Three-way merge without a worktree (GIT_ENGINE §7): the merged tree, or
   * the conflicting paths. Writes tree and blob objects only (unreferenced
   * ones are pruned by gc), never a ref. `pool: 'read'` for the
   * mergeability shown on the detail page (ADR-042 §6).
   */
  async mergeTree(gitDir: string, ours: string, theirs: string, pool: 'read' | 'write' = 'write'): Promise<{ tree: string; conflicts: string[] }> {
    const args = ['merge-tree', '--write-tree', '-z', '--name-only', '--no-messages', '--end-of-options', ours, theirs];
    const result = await this.runner.run({ args, gitDir, pool });
    if (result.exitCode !== 0 && result.exitCode !== 1) throw new GitCommandError('merge-tree', result.exitCode);
    const [tree = '', ...rest] = result.stdout.toString('utf8').split('\0');
    const conflicts = result.exitCode === 1 ? [...new Set(rest.filter(Boolean))] : [];
    return { tree: tree.trim(), conflicts };
  }

  /**
   * commit-tree with the given parents; author = the user, committer = the
   * platform (GIT_ENGINE §7). The message goes through stdin. Returns the id.
   */
  async commitTree(gitDir: string, opts: { tree: string; parents: string[]; message: string; author: GitIdentity; date: Date }): Promise<string> {
    const when = opts.date.toISOString();
    const parents = opts.parents.flatMap((p) => ['-p', p]);
    return this.git(gitDir, ['commit-tree', ...parents, '-F', '-', '--end-of-options', opts.tree], opts.message.endsWith('\n') ? opts.message : `${opts.message}\n`, {
      GIT_AUTHOR_NAME: identityPart(opts.author.name),
      GIT_AUTHOR_EMAIL: identityPart(opts.author.email),
      GIT_AUTHOR_DATE: when,
      GIT_COMMITTER_NAME: identityPart(this.config.GIT_COMMITTER_NAME),
      GIT_COMMITTER_EMAIL: identityPart(this.config.GIT_COMMITTER_EMAIL),
      GIT_COMMITTER_DATE: when,
    });
  }

  /**
   * Annotated tag (GIT_ENGINE §7, ADR-044 §3): `git tag -a`, message from
   * stdin kept as written (no comment stripping, so Markdown headings stay),
   * tagger = the user. `git tag` never overwrites: false = a ref with that
   * name (or a conflicting one, a/b next to a) exists.
   */
  async createTag(gitDir: string, opts: { name: string; commit: string; message: string; tagger: GitIdentity; date: Date }): Promise<boolean> {
    const when = opts.date.toISOString();
    const message = opts.message.trim() === '' ? opts.name : opts.message;
    const result = await this.runner.run({
      args: ['tag', '-a', '--cleanup=whitespace', '-F', '-', '--end-of-options', opts.name, opts.commit],
      gitDir,
      stdin: message.endsWith('\n') ? message : `${message}\n`,
      pool: 'write',
      extraEnv: {
        GIT_COMMITTER_NAME: identityPart(opts.tagger.name),
        GIT_COMMITTER_EMAIL: identityPart(opts.tagger.email),
        GIT_COMMITTER_DATE: when,
      },
    });
    return result.exitCode === 0;
  }

  /** Points HEAD (the default branch) at an existing branch. */
  async setHead(gitDir: string, branch: string): Promise<void> {
    await this.git(gitDir, ['symbolic-ref', 'HEAD', `refs/heads/${branch}`]);
  }

  private async read(gitDir: string, args: string[], maxOutputBytes?: number): Promise<string> {
    const result = await this.runner.run({ args, gitDir, maxOutputBytes });
    if (result.exitCode !== 0) throw new GitCommandError(args[0] ?? '', result.exitCode);
    return result.stdout.toString('utf8').trim();
  }

  private async git(gitDir: string, args: string[], stdin?: string, extraEnv?: Record<string, string>): Promise<string> {
    const result = await this.runner.run({ args, gitDir, stdin, extraEnv, pool: 'write' });
    if (result.exitCode !== 0) throw new GitCommandError(args[0] ?? '', result.exitCode);
    return result.stdout.toString('utf8').trim();
  }
}
