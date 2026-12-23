import { BadRequestException, Inject, Injectable, NotFoundException, PayloadTooLargeException, ServiceUnavailableException, UnprocessableEntityException } from '@nestjs/common';
import { BLAME_LIMITS, normalizeRepoPath, splitRefPath, type Blame, type Blob, type Readme, type Refs, type Tree } from '@tayyar/shared';
import { APP_CONFIG } from '../../core/config/config.module.js';
import type { AppConfig } from '../../core/config/env.js';
import { findReadme, GitReader, isMarkdownName, type TreeEntry } from '../git/git-reader.js';
import { GitTimeoutError, RepositoryStorageMissingError } from '../git/git.errors.js';
import { RepoStorage } from '../git/repo-storage.js';
import type { ResourceGrant } from '../rbac/permission.guard.js';
import { contentDisposition, decodeText, imageTypeOf, RAW_SECURITY_HEADERS } from './content-type.js';
import type { ResolvedRepository } from './repository.resolver.js';

/** Entries returned for one directory; larger ones are cut (truncated: true). */
export const TREE_LIMIT = 1_000;
/** A symlink blob is its target path; anything longer is not a sensible link. */
const SYMLINK_MAX = 4_096;

export interface RawFile {
  body: Buffer;
  headers: Record<string, string>;
}

/** Blame results kept in memory: they never change for a commit and path (ADR-069 §4). */
const BLAME_CACHE_ENTRIES = 64;
const BLAME_CACHE_BYTES = 32 * 1024 * 1024;

const join = (dir: string, name: string) => (dir ? `${dir}/${name}` : name);
const baseName = (path: string) => path.slice(path.lastIndexOf('/') + 1);

/**
 * Read-only browsing (GIT_ENGINE_DESIGN §6, ADR-039 §7). The guard already
 * decided repository.read; here refs and paths arrive validated (zod) and
 * reach git only through GitReader. Nothing user-supplied becomes a file
 * system path: the repository directory comes from its id.
 */
@Injectable()
export class RepositoryContentService {
  private readonly blames = new Map<string, { blame: Omit<Blame, 'ref'>; bytes: number }>();
  private blameBytes = 0;

  constructor(
    private readonly reader: GitReader,
    private readonly storage: RepoStorage,
    @Inject(APP_CONFIG) private readonly config: AppConfig,
  ) {}

  async refs(grant: ResourceGrant<ResolvedRepository>): Promise<Refs> {
    const gitDir = await this.gitDir(grant);
    const refs = await this.reader.listRefs(gitDir);
    return { defaultBranch: grant.resource.repository.defaultBranch, ...refs };
  }

  async tree(grant: ResourceGrant<ResolvedRepository>, ref: string, path: string): Promise<Tree> {
    const gitDir = await this.gitDir(grant);
    const commit = await this.commit(gitDir, ref);
    const entry = await this.entry(gitDir, commit, path);
    if (entry.kind !== 'tree') throw new BadRequestException('not_a_directory');
    const entries = await this.reader.listTree(gitDir, entry.oid);
    return {
      ref,
      commit: await this.reader.commitSummary(gitDir, commit),
      path,
      entries: entries.slice(0, TREE_LIMIT).map((e) => ({ ...e, path: join(path, e.name) })),
      truncated: entries.length > TREE_LIMIT,
    };
  }

  async blob(grant: ResourceGrant<ResolvedRepository>, ref: string, path: string): Promise<Blob> {
    const gitDir = await this.gitDir(grant);
    const commit = await this.commit(gitDir, ref);
    const entry = await this.entry(gitDir, commit, path);
    if (entry.kind === 'tree') throw new BadRequestException('not_a_file');
    const base = { ref, commitOid: commit, path, name: baseName(path), oid: entry.oid, size: entry.size };
    if (entry.kind === 'submodule') return { ...base, display: 'submodule', content: entry.oid };
    if (entry.kind === 'symlink') {
      const target = decodeText(await this.reader.readBlob(gitDir, entry.oid, SYMLINK_MAX));
      return { ...base, display: 'symlink', content: target };
    }
    if ((entry.size ?? 0) > this.config.GIT_VIEW_MAX_BYTES) return { ...base, display: 'too_large', content: null };
    const bytes = await this.reader.readBlob(gitDir, entry.oid, this.config.GIT_VIEW_MAX_BYTES);
    if (imageTypeOf(bytes)) return { ...base, display: 'image', content: null };
    const text = decodeText(bytes);
    return text === null ? { ...base, display: 'binary', content: null } : { ...base, display: 'text', content: text };
  }

  /**
   * Who last changed each line (ADR-069). Text files only, within 1 MiB and
   * 5,000 lines (checked before git runs); git is stopped after 10 s.
   */
  async blame(grant: ResourceGrant<ResolvedRepository>, ref: string, path: string): Promise<Blame> {
    const gitDir = await this.gitDir(grant);
    const commit = await this.commit(gitDir, ref);
    const key = `${grant.resource.repository.id}\0${commit}\0${path}`;
    const cached = this.blames.get(key);
    if (cached) {
      // most recently used last
      this.blames.delete(key);
      this.blames.set(key, cached);
      return { ref, ...cached.blame };
    }
    const entry = await this.entry(gitDir, commit, path);
    if (entry.kind === 'tree') throw new BadRequestException('not_a_file');
    if (entry.kind !== 'blob') throw new UnprocessableEntityException('blame_unsupported');
    if ((entry.size ?? 0) > BLAME_LIMITS.maxBytes) throw new UnprocessableEntityException('blame_too_large');
    const bytes = await this.reader.readBlob(gitDir, entry.oid, BLAME_LIMITS.maxBytes);
    const text = imageTypeOf(bytes) ? null : decodeText(bytes);
    if (text === null) throw new UnprocessableEntityException('blame_binary');
    const lineCount = text === '' ? 0 : text.split('\n').length - (text.endsWith('\n') ? 1 : 0);
    if (lineCount > BLAME_LIMITS.maxLines) throw new UnprocessableEntityException('blame_too_large');
    let result;
    try {
      result = await this.reader.blame(gitDir, commit, path, BLAME_LIMITS.timeoutMs);
    } catch (error) {
      if (error instanceof GitTimeoutError) throw new ServiceUnavailableException('blame_timeout');
      throw error;
    }
    const blame = { commit, path, lines: result.lines, commits: result.commits, ranges: result.ranges };
    this.remember(key, blame, bytes.length + Object.keys(blame.commits).length * 512 + blame.ranges.length * 64);
    return { ref, ...blame };
  }

  private remember(key: string, blame: Omit<Blame, 'ref'>, bytes: number): void {
    if (bytes > BLAME_CACHE_BYTES) return;
    this.blames.set(key, { blame, bytes });
    this.blameBytes += bytes;
    for (const [oldest, value] of this.blames) {
      if (this.blames.size <= BLAME_CACHE_ENTRIES && this.blameBytes <= BLAME_CACHE_BYTES) break;
      this.blames.delete(oldest);
      this.blameBytes -= value.bytes;
    }
  }

  async readme(grant: ResourceGrant<ResolvedRepository>, ref: string, path: string): Promise<Readme> {
    const gitDir = await this.gitDir(grant);
    const commit = await this.commit(gitDir, ref);
    const dir = await this.entry(gitDir, commit, path);
    if (dir.kind !== 'tree') throw new BadRequestException('not_a_directory');
    const readme = findReadme(await this.reader.listTree(gitDir, dir.oid));
    if (!readme) throw new NotFoundException('readme_not_found');
    const result = { path: join(path, readme.name), name: readme.name, markdown: isMarkdownName(readme.name) };
    if ((readme.size ?? 0) > this.config.GIT_VIEW_MAX_BYTES) return { ...result, content: null };
    return { ...result, content: decodeText(await this.reader.readBlob(gitDir, readme.oid, this.config.GIT_VIEW_MAX_BYTES)) };
  }

  /**
   * `/raw/<ns>/<repo>/<ref...>/<path...>` (ADR-020): the longest branch,
   * then tag, prefix is the ref. Text is text/plain, PNG/JPEG/GIF/WebP are
   * served as images, anything else is an attachment; always sandboxed.
   */
  async raw(grant: ResourceGrant<ResolvedRepository>, segments: readonly string[]): Promise<RawFile> {
    const gitDir = await this.gitDir(grant);
    const refs = await this.reader.listRefs(gitDir);
    const split = splitRefPath(segments, {
      branches: new Set(refs.branches.map((b) => b.name)),
      tags: new Set(refs.tags.map((t) => t.name)),
    });
    if (!split) throw new NotFoundException('ref_not_found');
    const path = normalizeRepoPath(split.path);
    if (path === null || path === '') throw new BadRequestException('invalid_path');
    const commit = await this.commit(gitDir, split.ref);
    const entry = await this.entry(gitDir, commit, path);
    if (entry.kind === 'tree' || entry.kind === 'submodule') throw new BadRequestException('not_a_file');
    if ((entry.size ?? 0) > this.config.GIT_RAW_MAX_BYTES) throw new PayloadTooLargeException('file_too_large');
    const body = await this.reader.readBlob(gitDir, entry.oid, this.config.GIT_RAW_MAX_BYTES);
    const name = baseName(path);
    const image = entry.kind === 'blob' ? imageTypeOf(body) : null;
    const text = image ? null : decodeText(body);
    const headers: Record<string, string> = { ...RAW_SECURITY_HEADERS };
    if (image) {
      headers['Content-Type'] = image;
      headers['Content-Disposition'] = contentDisposition('inline', name);
    } else if (text !== null) {
      headers['Content-Type'] = 'text/plain; charset=utf-8';
      headers['Content-Disposition'] = contentDisposition('inline', name);
    } else {
      headers['Content-Type'] = 'application/octet-stream';
      headers['Content-Disposition'] = contentDisposition('attachment', name);
    }
    return { body, headers };
  }

  private async gitDir(grant: ResourceGrant<ResolvedRepository>): Promise<string> {
    const { id } = grant.resource.repository;
    if (!(await this.storage.exists(id))) throw new RepositoryStorageMissingError(`repository ${id} is missing on disk`);
    return this.storage.pathFor(id);
  }

  private async commit(gitDir: string, ref: string): Promise<string> {
    const resolved = await this.reader.resolve(gitDir, ref);
    if (!resolved) throw new NotFoundException('ref_not_found');
    return resolved.oid;
  }

  private async entry(gitDir: string, commit: string, path: string): Promise<TreeEntry> {
    const entry = await this.reader.entryAt(gitDir, commit, path);
    if (!entry) throw new NotFoundException('path_not_found');
    return entry;
  }
}
