import {
  ConflictException,
  ForbiddenException,
  Inject,
  Injectable,
  Logger,
  NotFoundException,
  PayloadTooLargeException,
  ServiceUnavailableException,
  UnprocessableEntityException,
} from '@nestjs/common';
import { type BranchChange, type WebCommitRequest, type WebCommitResponse } from '@tayyar/shared';
import { CLOCK, type Clock } from '../../core/clock/clock.js';
import { APP_CONFIG } from '../../core/config/config.module.js';
import type { AppConfig } from '../../core/config/env.js';
import type { ClientContext } from '../../core/http/client-context.js';
import { PrismaService, type Db } from '../../core/prisma/prisma.service.js';
import { AuditService } from '../audit/audit.service.js';
import { auditActorOf, type AuthContext } from '../auth/auth.decorators.js';
import { BranchProtectionService } from '../branch-protection/branch-protection.service.js';
import { GitReader } from '../git/git-reader.js';
import { GitWriter } from '../git/git-writer.js';
import { RepositoryStorageMissingError } from '../git/git.errors.js';
import { RepoStorage } from '../git/repo-storage.js';
import { TreeEditFailure, type TreeChange } from '../git/tree-edit.js';
import { WriteGate } from '../git/write-gate.js';
import { PullRequestsService } from '../pull-requests/pull-requests.service.js';
import { assertGranted, type ResourceGrant } from '../rbac/permission.guard.js';
import { RefUpdatesService } from '../ref-updates/ref-updates.service.js';
import type { ResolvedRepository } from '../repositories/repository.resolver.js';
import { SecretScanService } from '../secret-scan/secret-scan.service.js';

type Grant = ResourceGrant<ResolvedRepository>;

const BASE64 = /^(?:[A-Za-z0-9+/]{4})*(?:[A-Za-z0-9+/]{2}==|[A-Za-z0-9+/]{3}=)?$/;
/** Paths and findings kept in audit metadata. */
const AUDIT_PATHS = 20;
const SHOWN_FINDINGS = 10;
const zeros = (oid: string) => '0'.repeat(oid.length);

/**
 * What another module adds to a web commit (ADR-072 §5): `Co-authored-by`
 * trailers, and work done in the same transaction as the ref update.
 */
export interface WebCommitExtra {
  coAuthors?: Array<{ name: string; email: string }>;
  within?: (tx: Db, commit: string) => Promise<void>;
}

/** Trailer values stay on one line. */
const trailerSafe = (v: string) => v.replace(/[\r\n<>]/g, ' ').trim();

/**
 * Commits of files edited, created, uploaded or deleted in the browser
 * (ADR-067). The same rules as a push apply, checked here in the app
 * because no hook runs: repository.push, archive, write freeze, branch
 * protection, secret scanning; then a compare-and-swap ref update and
 * the after-push work (CI, Pages, pull requests, notifications).
 */
@Injectable()
export class WebCommitService {
  private readonly logger = new Logger('WebCommit');

  constructor(
    private readonly prisma: PrismaService,
    private readonly reader: GitReader,
    private readonly writer: GitWriter,
    private readonly storage: RepoStorage,
    private readonly gate: WriteGate,
    private readonly audit: AuditService,
    private readonly refUpdates: RefUpdatesService,
    private readonly protection: BranchProtectionService,
    private readonly secrets: SecretScanService,
    private readonly pulls: PullRequestsService,
    @Inject(APP_CONFIG) private readonly config: AppConfig,
    @Inject(CLOCK) private readonly clock: Clock,
  ) {}

  async commit(grant: Grant, auth: AuthContext, body: WebCommitRequest, client: ClientContext, extra: WebCommitExtra = {}): Promise<WebCommitResponse> {
    assertGranted(grant, 'repository.push');
    const changes = this.decode(body);
    const gitDir = await this.gitDir(grant);
    await this.gate.assertWritable();
    const { repository } = grant.resource;

    // Where the commit goes on top of: the branch as it is now.
    const head = await this.reader.branchOid(gitDir, body.branch);
    if (head === null) {
      const empty = (await this.reader.listBranches(gitDir)).length === 0;
      if (!(empty && body.baseOid === null && body.branch === repository.defaultBranch && body.target.kind === 'direct')) {
        throw new NotFoundException('branch_not_found');
      }
    }
    if (head !== body.baseOid) await this.assertUntouched(gitDir, body.baseOid, head, changes);

    const target = body.target.kind === 'direct' ? body.branch : body.target.branch;
    const change: BranchChange = body.target.kind === 'direct' && head !== null ? 'update' : 'create';
    // Early answer before any object is written; repeated under the lock below.
    await this.protection.assertChangeAllowed(this.prisma, repository.id, target, change, grant.access.role);
    if (body.target.kind === 'branch' && (await this.reader.branchOid(gitDir, target)) !== null) throw new ConflictException('branch_exists');

    const trailers = (extra.coAuthors ?? []).map((a) => `Co-authored-by: ${trailerSafe(a.name)} <${trailerSafe(a.email)}>`);
    const message = [body.message, body.description.trim(), trailers.join('\n')].filter((part) => part !== '').join('\n\n');
    let built: { commit: string; unchanged: boolean };
    try {
      built = await this.writer.commitChanges(gitDir, {
        parent: head,
        changes,
        message,
        author: { name: auth.user.displayName, email: auth.user.email },
        date: this.clock.now(),
      });
    } catch (err) {
      if (!(err instanceof TreeEditFailure)) throw err;
      const { error, path } = err.detail;
      if (error === 'unsupported_entry') throw new UnprocessableEntityException({ statusCode: 422, error: 'Unprocessable Entity', message: error, path });
      throw new ConflictException({ statusCode: 409, error: 'Conflict', message: error, path });
    }
    if (built.unchanged) throw new UnprocessableEntityException('no_changes');

    await this.scan(grant, auth, client, gitDir, built.commit, target);

    await this.prisma.$transaction(async (tx) => {
      await this.lock(tx, grant);
      // Rules are read under the repository lock, which rule changes take too (ADR-043 §4).
      await this.protection.assertChangeAllowed(tx, repository.id, target, change, grant.access.role);
      const expected = change === 'update' ? head! : zeros(built.commit);
      if (!(await this.writer.updateRef(gitDir, `refs/heads/${target}`, built.commit, expected))) {
        // Moved since we read it (a push, another tab), or a new branch name taken meanwhile.
        throw new ConflictException(body.target.kind === 'branch' ? 'branch_exists' : 'file_changed');
      }
      if (head === null) await this.writer.setHead(gitDir, target);
      // like a push (ADR-067 §10): the repository is no longer empty, the push time moves
      await tx.repository.update({ where: { id: repository.id }, data: { pushedAt: this.clock.now(), isEmpty: false } });
      await this.audit.record(tx, {
        action: 'repository.file_committed',
        actor: auditActorOf(auth),
        target: { type: 'repository', id: repository.id },
        namespaceId: grant.resource.namespaceId,
        repositoryId: repository.id,
        client,
        metadata: {
          repository: grant.resource.label,
          branch: target,
          commit: built.commit,
          kind: body.target.kind,
          ...(body.target.kind === 'branch' ? { from: body.branch } : {}),
          files: changes.length,
          paths: changes.slice(0, AUDIT_PATHS).map((c) => (c.op === 'put' && c.from && c.from !== c.path ? `${c.from} -> ${c.path}` : `${c.op} ${c.path}`)),
        },
      });
      const actor = { type: auth.via === 'pat' ? ('TOKEN' as const) : ('USER' as const), id: auth.user.id, username: auth.user.username };
      await this.refUpdates.applied(
        tx,
        { repository: { id: repository.id, namespaceId: grant.resource.namespaceId, label: grant.resource.label }, gitDir, actor, transport: 'api', client },
        [{ ref: `refs/heads/${target}`, oldOid: expected, newOid: built.commit, forced: false }],
      );
      await extra.within?.(tx, built.commit);
    });

    let pullRequest: number | null = null;
    if (body.target.kind === 'branch') {
      try {
        const pr = await this.pulls.create(grant, auth, { title: body.message, body: body.description, source: target, target: body.branch, draft: false }, client);
        pullRequest = pr.number;
      } catch (err) {
        // The commit stands on its branch; the page offers "open a pull request" instead.
        this.logger.warn(`pull request after web commit on ${grant.resource.label}: ${err instanceof Error ? err.message : 'failed'}`);
      }
    }
    return { commit: built.commit, branch: target, pullRequest };
  }

  /** Contents to bytes, within the limits (ADR-067 §8). */
  private decode(body: WebCommitRequest): TreeChange[] {
    const { WEB_COMMIT_MAX_FILE_BYTES: fileMax, WEB_COMMIT_MAX_BYTES: totalMax, WEB_COMMIT_MAX_FILES: filesMax } = this.config;
    const tooLarge = (limit: 'files' | 'file' | 'total', path?: string) =>
      new PayloadTooLargeException({ statusCode: 413, error: 'Payload Too Large', message: 'too_large', limit, ...(path ? { path } : {}) });
    if (body.changes.length > filesMax) throw tooLarge('files');
    let total = 0;
    return body.changes.map((c): TreeChange => {
      if (c.op === 'delete') return c;
      if (c.encoding === 'base64' && !BASE64.test(c.content)) throw new UnprocessableEntityException({ statusCode: 422, error: 'Unprocessable Entity', message: 'invalid_content', path: c.path });
      const content = Buffer.from(c.content, c.encoding === 'base64' ? 'base64' : 'utf8');
      if (content.length > fileMax) throw tooLarge('file', c.path);
      total += content.length;
      if (total > totalMax) throw tooLarge('total');
      return { op: 'put', path: c.path, content, ...(c.from !== undefined && c.from !== c.path ? { from: c.from } : {}), ...(c.create ? { create: true } : {}) };
    });
  }

  /**
   * The branch moved since the editor opened (ADR-067 §5): fine unless one
   * of the paths this commit touches changed in between; then 409
   * file_changed with those paths, and the user decides.
   */
  private async assertUntouched(gitDir: string, base: string | null, head: string | null, changes: TreeChange[]): Promise<void> {
    const paths = [...new Set(changes.flatMap((c) => (c.op === 'put' && c.from ? [c.path, c.from] : [c.path])))];
    const baseCommit = base === null ? null : await this.reader.resolve(gitDir, base);
    const changed: string[] = [];
    for (const path of paths) {
      const before = baseCommit ? ((await this.reader.entryAt(gitDir, baseCommit.oid, path))?.oid ?? null) : null;
      const now = head ? ((await this.reader.entryAt(gitDir, head, path))?.oid ?? null) : null;
      // an unknown base (history rewritten) counts as every path changed
      if (before !== now || (base !== null && baseCommit === null)) changed.push(path);
    }
    if (changed.length > 0) throw new ConflictException({ statusCode: 409, error: 'Conflict', message: 'file_changed', paths: changed.slice(0, AUDIT_PATHS), head });
  }

  /** ADR-064 on the new commit, before any ref moves; the values never leave the scan. */
  private async scan(grant: Grant, auth: AuthContext, client: ClientContext, gitDir: string, commit: string, branch: string): Promise<void> {
    const flags = await this.prisma.repository.findUnique({ where: { id: grant.resource.repository.id }, select: { secretScanEnabled: true } });
    if (!flags?.secretScanEnabled) return;
    const scan = await this.secrets.scan(gitDir, [commit], {});
    const base = {
      actor: auditActorOf(auth),
      target: { type: 'repository' as const, id: grant.resource.repository.id },
      namespaceId: grant.resource.namespaceId,
      repositoryId: grant.resource.repository.id,
      client,
    };
    if (scan.complete && scan.findings.length > 0) {
      await this.audit.record(this.prisma, {
        ...base,
        action: 'repository.file_commit_refused',
        metadata: { repository: grant.resource.label, branch, reason: 'secret_detected', findings: scan.findings.slice(0, AUDIT_PATHS).map((f) => `${f.rule} ${f.path}:${f.line}`) },
      });
      throw new UnprocessableEntityException({
        statusCode: 422,
        error: 'Unprocessable Entity',
        message: 'secret_detected',
        findings: scan.findings.slice(0, SHOWN_FINDINGS).map((f) => ({ path: f.path, line: f.line, label: f.label, preview: f.preview })),
        more: Math.max(0, scan.findings.length - SHOWN_FINDINGS),
      });
    }
    if (!scan.complete && scan.reason === 'error') throw new ServiceUnavailableException('secret_scan_failed');
    if (!scan.complete) {
      await this.audit.record(this.prisma, {
        ...base,
        action: 'git.push.secret_scan_incomplete',
        metadata: { repository: grant.resource.label, transport: 'web_edit', reason: scan.reason, refs: [`refs/heads/${branch}`] },
      });
    }
  }

  private async gitDir(grant: Grant): Promise<string> {
    const { id } = grant.resource.repository;
    if (!(await this.storage.exists(id))) throw new RepositoryStorageMissingError(`repository ${id} is missing on disk`);
    return this.storage.pathFor(id);
  }

  /** Row lock; archived or deleted meanwhile = refused like the guard would. */
  private async lock(tx: Db, grant: Grant): Promise<void> {
    const [row] = await tx.$queryRaw<{ is_archived: boolean }[]>`
      SELECT is_archived FROM repositories
      WHERE id = ${grant.resource.repository.id}::uuid AND deleted_at IS NULL FOR UPDATE`;
    if (!row) throw new NotFoundException('not_found');
    if (row.is_archived) throw new ForbiddenException('repository_archived');
  }
}
