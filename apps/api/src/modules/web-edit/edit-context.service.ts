import { BadRequestException, Inject, Injectable, NotFoundException } from '@nestjs/common';
import { normalizeRepoPath, protectionRefusal, type EditContext, type NotEditable } from '@tayyar/shared';
import { APP_CONFIG } from '../../core/config/config.module.js';
import type { AppConfig } from '../../core/config/env.js';
import { PrismaService } from '../../core/prisma/prisma.service.js';
import type { AuthContext } from '../auth/auth.decorators.js';
import { BranchProtectionService } from '../branch-protection/branch-protection.service.js';
import { GitReader } from '../git/git-reader.js';
import { RepositoryStorageMissingError } from '../git/git.errors.js';
import { RepoStorage } from '../git/repo-storage.js';
import { decide } from '../rbac/access-policy.js';
import type { ResourceGrant } from '../rbac/permission.guard.js';
import type { ResolvedRepository } from '../repositories/repository.resolver.js';

/** Bytes looked at for NUL when telling text from binary (like git). */
const SNIFF_BYTES = 8000;
const BOM = Buffer.from([0xef, 0xbb, 0xbf]);
/** Suggested branch names tried before giving up on a free one. */
const PATCH_TRIES = 1000;

/**
 * What the editor and the commit dialog may offer (ADR-067 §2, §3): the
 * branch and its head (the concurrency base), whether the caller may
 * commit and whether protection lets them commit to the branch itself,
 * a free branch name, and the file as editable text.
 */
@Injectable()
export class EditContextService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly reader: GitReader,
    private readonly storage: RepoStorage,
    private readonly protection: BranchProtectionService,
    @Inject(APP_CONFIG) private readonly config: AppConfig,
  ) {}

  async context(grant: ResourceGrant<ResolvedRepository>, auth: AuthContext, ref: string, rawPath: string): Promise<EditContext> {
    const path = normalizeRepoPath(rawPath);
    if (path === null) throw new BadRequestException('invalid_path');
    const gitDir = await this.gitDir(grant);
    const { repository } = grant.resource;
    const branches = await this.reader.listBranches(gitDir);

    let branch: string | null;
    let headOid: string | null;
    if (branches.length === 0 && ref === repository.defaultBranch) {
      // empty repository: the first commit creates the default branch
      branch = ref;
      headOid = null;
    } else {
      const resolved = await this.reader.resolve(gitDir, ref);
      if (!resolved) throw new NotFoundException('ref_not_found');
      branch = resolved.kind === 'branch' ? ref : null;
      headOid = resolved.oid;
    }

    const canCommit = branch !== null && decide(grant.access, 'repository.push') === 'allow' && !grant.resource.ctx.isArchived;
    let directBlocked: EditContext['directBlocked'] = null;
    if (branch !== null) {
      const refusal = protectionRefusal(await this.protection.forBranch(this.prisma, repository.id, branch), headOid ? 'update' : 'create', grant.access.role);
      if (refusal === 'pull_request_required' || refusal === 'push_role') directBlocked = refusal;
    }

    return {
      branch,
      headOid: branch === null ? null : headOid,
      canCommit,
      directAllowed: canCommit && directBlocked === null,
      directBlocked,
      suggestedBranch: this.suggest(auth.user.username, new Set(branches.map((b) => b.name))),
      file: path === '' || headOid === null ? null : await this.file(gitDir, headOid, path),
      limits: { fileBytes: this.config.WEB_COMMIT_MAX_FILE_BYTES, totalBytes: this.config.WEB_COMMIT_MAX_BYTES, files: this.config.WEB_COMMIT_MAX_FILES },
    };
  }

  /** null: `path` is a folder or nothing yet (a new file may make it, ADR-067 §10). */
  private async file(gitDir: string, commit: string, path: string): Promise<EditContext['file']> {
    const entry = await this.reader.entryAt(gitDir, commit, path);
    if (!entry || entry.kind === 'tree') return null;
    const size = entry.size ?? 0;
    const notEditable = (reason: NotEditable) => ({ oid: entry.oid, size, editable: false, reason, eol: 'lf' as const, bom: false, content: null });
    if (entry.kind === 'symlink' || entry.kind === 'submodule') return notEditable(entry.kind);
    if (size > Math.min(this.config.GIT_VIEW_MAX_BYTES, this.config.WEB_COMMIT_MAX_FILE_BYTES)) return notEditable('too_large');
    const bytes = await this.reader.readBlob(gitDir, entry.oid, size + 1);
    if (bytes.subarray(0, SNIFF_BYTES).includes(0)) return notEditable('binary');
    const bom = bytes.subarray(0, 3).equals(BOM);
    let text: string;
    try {
      text = new TextDecoder('utf-8', { fatal: true, ignoreBOM: true }).decode(bom ? bytes.subarray(3) : bytes);
    } catch {
      return notEditable('not_utf8');
    }
    const eol = text.includes('\r\n') ? ('crlf' as const) : ('lf' as const);
    return { oid: entry.oid, size, editable: true, reason: null, eol, bom, content: eol === 'crlf' ? text.replace(/\r\n/g, '\n') : text };
  }

  private suggest(username: string, taken: Set<string>): string {
    for (let n = 1; n <= PATCH_TRIES; n++) {
      const name = `${username}-patch-${n}`;
      if (!taken.has(name)) return name;
    }
    return `${username}-patch-${Date.now()}`;
  }

  private async gitDir(grant: ResourceGrant<ResolvedRepository>): Promise<string> {
    const { id } = grant.resource.repository;
    if (!(await this.storage.exists(id))) throw new RepositoryStorageMissingError(`repository ${id} is missing on disk`);
    return this.storage.pathFor(id);
  }
}
