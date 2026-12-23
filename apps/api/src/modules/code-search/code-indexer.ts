import { existsSync } from 'node:fs';
import { Inject, Injectable } from '@nestjs/common';
import { excludedByPath, extensionOf, languageOf } from '@tayyar/shared';
import { APP_CONFIG } from '../../core/config/config.module.js';
import type { AppConfig } from '../../core/config/env.js';
import { PrismaService } from '../../core/prisma/prisma.service.js';
import { GitReader, type TreeFile } from '../git/git-reader.js';
import { RepoStorage } from '../git/repo-storage.js';
import { indexableText } from './code-index.rules.js';

/** One `cat-file --batch` reads at most this many bytes. */
const READ_BATCH_BYTES = 16 * 1024 * 1024;
const READ_BATCH_FILES = 500;
const DELETE_BATCH = 1000;
/** a longer line marks a minified / generated file (ADR-068 §3) */
export const MAX_LINE_CHARS = 4096;

export type IndexOutcome =
  | { kind: 'indexed'; commit: string | null; branch: string; files: number; bytes: number; partial: boolean }
  /** the repository is deleted: its rows are gone */
  | { kind: 'removed' };

/**
 * Brings one repository's index in line with its default branch (ADR-068
 * §3). The tree is listed (`ls-tree -r`) and compared with the index by blob
 * OID: only new and changed files are read (`cat-file --batch`), files that
 * are gone or no longer qualify are deleted. A force push, a new default
 * branch and a first index take the same path.
 */
@Injectable()
export class CodeIndexer {
  constructor(
    private readonly prisma: PrismaService,
    private readonly reader: GitReader,
    private readonly repos: RepoStorage,
    @Inject(APP_CONFIG) private readonly config: AppConfig,
  ) {}

  async index(repositoryId: string): Promise<IndexOutcome> {
    const repo = await this.prisma.repository.findUnique({
      where: { id: repositoryId },
      select: { deletedAt: true, defaultBranch: true, namespace: { select: { project: { select: { deletedAt: true } } } } },
    });
    if (!repo || repo.deletedAt || repo.namespace.project?.deletedAt) {
      await this.prisma.$transaction([
        this.prisma.codeSearchFile.deleteMany({ where: { repositoryId } }),
        this.prisma.codeSearchRepo.deleteMany({ where: { repositoryId } }),
      ]);
      return { kind: 'removed' };
    }
    const gitDir = this.repos.pathFor(repositoryId);
    if (!existsSync(gitDir)) throw new IndexError('code_index_repo_missing');
    const branch = repo.defaultBranch;
    const head = await this.reader.branchOid(gitDir, branch);
    if (!head) {
      await this.prisma.codeSearchFile.deleteMany({ where: { repositoryId } });
      return { kind: 'indexed', commit: null, branch, files: 0, bytes: 0, partial: false };
    }

    const { wanted, partial } = this.select(await this.reader.treeFiles(gitDir, head));
    const indexed = new Map(
      (await this.prisma.codeSearchFile.findMany({ where: { repositoryId }, select: { path: true, blobOid: true } })).map((f) => [f.path, f.blobOid]),
    );
    const wantedPaths = new Set(wanted.map((f) => f.path));
    const gone = [...indexed.keys()].filter((p) => !wantedPaths.has(p));
    const changed = wanted.filter((f) => indexed.get(f.path) !== f.oid);

    for (let i = 0; i < gone.length; i += DELETE_BATCH) {
      await this.prisma.codeSearchFile.deleteMany({ where: { repositoryId, path: { in: gone.slice(i, i + DELETE_BATCH) } } });
    }
    for (const batch of batches(changed)) {
      const blobs = await this.reader.readBlobs(gitDir, [...new Set(batch.map((f) => f.oid))], batch.reduce((n, f) => n + f.size, 0));
      const rows = [];
      for (const f of batch) {
        const bytes = blobs.get(f.oid);
        const text = bytes ? indexableText(bytes, MAX_LINE_CHARS) : null;
        if (!text?.ok) continue;
        const ext = extensionOf(f.path);
        rows.push({ repositoryId, path: f.path, blobOid: f.oid, ext: /^[a-z0-9_+-]{1,20}$/.test(ext) ? ext : '', language: languageOf(f.path), size: f.size, content: text.text });
      }
      // a changed file that no longer qualifies (now binary) loses its old row
      await this.prisma.$transaction([
        this.prisma.codeSearchFile.deleteMany({ where: { repositoryId, path: { in: batch.map((f) => f.path) } } }),
        this.prisma.codeSearchFile.createMany({ data: rows }),
      ]);
    }

    const totals = await this.prisma.codeSearchFile.aggregate({ where: { repositoryId }, _count: { _all: true }, _sum: { size: true } });
    return { kind: 'indexed', commit: head, branch, files: totals._count._all, bytes: totals._sum.size ?? 0, partial };
  }

  /** Files that may enter the index, by path and size, in path order up to the repository limits. */
  private select(files: TreeFile[]): { wanted: TreeFile[]; partial: boolean } {
    const wanted: TreeFile[] = [];
    let bytes = 0;
    let partial = false;
    for (const f of [...files].sort((a, b) => (a.path < b.path ? -1 : a.path > b.path ? 1 : 0))) {
      if (f.size > this.config.CODE_SEARCH_MAX_FILE_BYTES || excludedByPath(f.path)) continue;
      if (wanted.length >= this.config.CODE_SEARCH_MAX_REPO_FILES || bytes + f.size > this.config.CODE_SEARCH_MAX_REPO_BYTES) {
        partial = true;
        break;
      }
      wanted.push(f);
      bytes += f.size;
    }
    return { wanted, partial };
  }
}

/** A failure to show to admins (no file content). An index run that cannot go on; the message is a code the web words (ADR-084). */
export class IndexError extends Error {}

function* batches(files: TreeFile[]): Generator<TreeFile[]> {
  let batch: TreeFile[] = [];
  let bytes = 0;
  for (const f of files) {
    if (batch.length > 0 && (bytes + f.size > READ_BATCH_BYTES || batch.length >= READ_BATCH_FILES)) {
      yield batch;
      batch = [];
      bytes = 0;
    }
    batch.push(f);
    bytes += f.size;
  }
  if (batch.length > 0) yield batch;
}
