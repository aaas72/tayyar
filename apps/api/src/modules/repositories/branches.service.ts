import { BadRequestException, ConflictException, ForbiddenException, Injectable, NotFoundException } from '@nestjs/common';
import { BRANCH_LIST_LIMIT, effectiveProtection, isValidRefName, type Branch, type BranchList } from '@tayyar/shared';
import type { ClientContext } from '../../core/http/client-context.js';
import { PrismaService, type Db } from '../../core/prisma/prisma.service.js';
import { AuditService } from '../audit/audit.service.js';
import { BranchProtectionService } from '../branch-protection/branch-protection.service.js';
import { auditActorOf, type AuthContext } from '../auth/auth.decorators.js';
import { GitReader } from '../git/git-reader.js';
import { GitWriter } from '../git/git-writer.js';
import { RepositoryStorageMissingError } from '../git/git.errors.js';
import { RepoStorage } from '../git/repo-storage.js';
import { WriteGate } from '../git/write-gate.js';
import { assertGranted, type ResourceGrant } from '../rbac/permission.guard.js';
import { RefUpdatesService, type RefChange } from '../ref-updates/ref-updates.service.js';
import type { ResolvedRepository } from './repository.resolver.js';

/**
 * Branches through the API (ADR-040 §11). Writes are compare-and-swap on the
 * ref, under the repository row lock (against a concurrent archive or
 * delete), and refused during a write freeze. Branch protection rules
 * (ADR-043 §4) narrow create and delete like they narrow a push.
 */
@Injectable()
export class BranchesService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly reader: GitReader,
    private readonly writer: GitWriter,
    private readonly storage: RepoStorage,
    private readonly gate: WriteGate,
    private readonly audit: AuditService,
    private readonly refUpdates: RefUpdatesService,
    private readonly protection: BranchProtectionService,
  ) {}

  async list(grant: ResourceGrant<ResolvedRepository>): Promise<BranchList> {
    const gitDir = await this.gitDir(grant);
    const defaultBranch = grant.resource.repository.defaultBranch;
    const all = await this.reader.listBranches(gitDir);
    const rules = await this.protection.rules(this.prisma, grant.resource.repository.id);
    const ordered = [...all.filter((b) => b.name === defaultBranch), ...all.filter((b) => b.name !== defaultBranch)];
    return {
      defaultBranch,
      branches: ordered
        .slice(0, BRANCH_LIST_LIMIT)
        .map((b): Branch => ({ ...b, isDefault: b.name === defaultBranch, protected: effectiveProtection(rules, b.name) !== null })),
      truncated: ordered.length > BRANCH_LIST_LIMIT,
    };
  }

  async create(grant: ResourceGrant<ResolvedRepository>, auth: AuthContext, name: string, from: string, client: ClientContext): Promise<Branch> {
    assertGranted(grant, 'repository.push');
    const gitDir = await this.gitDir(grant);
    await this.gate.assertWritable();
    const start = await this.reader.resolve(gitDir, from);
    if (!start) throw new NotFoundException('ref_not_found');
    let isProtected = false;
    await this.prisma.$transaction(async (tx) => {
      await this.lock(tx, grant);
      if ((await this.reader.branchOid(gitDir, name)) !== null) throw new ConflictException('branch_exists');
      // Rules are read under the repository lock, which rule changes take too (ADR-043 §4).
      await this.protection.assertChangeAllowed(tx, grant.resource.repository.id, name, 'create', grant.access.role);
      isProtected = (await this.protection.forBranch(tx, grant.resource.repository.id, name)) !== null;
      // CAS against "does not exist"; also fails on a name conflict such as a/b next to a.
      if (!(await this.writer.updateRef(gitDir, `refs/heads/${name}`, start.oid, '0'.repeat(start.oid.length)))) {
        throw new ConflictException('ref_conflict');
      }
      await this.record(tx, grant, auth, 'branch.created', client, { branch: name, oid: start.oid, from });
      await this.moved(tx, grant, auth, gitDir, client, { ref: `refs/heads/${name}`, oldOid: '0'.repeat(start.oid.length), newOid: start.oid, forced: false });
    });
    return {
      name,
      commit: await this.reader.commitSummary(gitDir, start.oid),
      isDefault: name === grant.resource.repository.defaultBranch,
      protected: isProtected,
    };
  }

  async remove(grant: ResourceGrant<ResolvedRepository>, auth: AuthContext, name: string, expectedOid: string | undefined, client: ClientContext): Promise<void> {
    assertGranted(grant, 'repository.push');
    if (!isValidRefName(name)) throw new BadRequestException('invalid_branch');
    const gitDir = await this.gitDir(grant);
    await this.gate.assertWritable();
    await this.prisma.$transaction(async (tx) => {
      const row = await this.lock(tx, grant);
      if (name === row.default_branch) throw new ConflictException('default_branch');
      const current = await this.reader.branchOid(gitDir, name);
      if (current === null) throw new NotFoundException('branch_not_found');
      await this.protection.assertChangeAllowed(tx, grant.resource.repository.id, name, 'delete', grant.access.role);
      const expected = expectedOid ?? current;
      if (expected !== current || !(await this.writer.updateRef(gitDir, `refs/heads/${name}`, null, expected))) {
        throw new ConflictException('ref_changed');
      }
      await this.record(tx, grant, auth, 'branch.deleted', client, { branch: name, oid: current });
      await this.moved(tx, grant, auth, gitDir, client, { ref: `refs/heads/${name}`, oldOid: current, newOid: '0'.repeat(current.length), forced: false });
    });
  }

  /** Pull requests follow the branch (ADR-042 §4). */
  private async moved(tx: Db, grant: ResourceGrant<ResolvedRepository>, auth: AuthContext, gitDir: string, client: ClientContext, change: RefChange): Promise<void> {
    const { resource } = grant;
    const actor = { type: auth.via === 'pat' ? ('TOKEN' as const) : ('USER' as const), id: auth.user.id, username: auth.user.username };
    await this.refUpdates.applied(
      tx,
      { repository: { id: resource.repository.id, namespaceId: resource.namespaceId, label: resource.label }, gitDir, actor, transport: 'api', client },
      [change],
    );
  }

  private async gitDir(grant: ResourceGrant<ResolvedRepository>): Promise<string> {
    const { id } = grant.resource.repository;
    if (!(await this.storage.exists(id))) throw new RepositoryStorageMissingError(`repository ${id} is missing on disk`);
    return this.storage.pathFor(id);
  }

  /** Row lock; archived or deleted meanwhile = refused like the guard would. */
  private async lock(tx: Db, grant: ResourceGrant<ResolvedRepository>): Promise<{ default_branch: string }> {
    const [row] = await tx.$queryRaw<{ is_archived: boolean; default_branch: string }[]>`
      SELECT is_archived, default_branch FROM repositories
      WHERE id = ${grant.resource.repository.id}::uuid AND deleted_at IS NULL FOR UPDATE`;
    if (!row) throw new NotFoundException('not_found');
    if (row.is_archived) throw new ForbiddenException('repository_archived');
    return row;
  }

  private record(
    tx: Db,
    grant: ResourceGrant<ResolvedRepository>,
    auth: AuthContext,
    action: 'branch.created' | 'branch.deleted',
    client: ClientContext,
    metadata: Record<string, string>,
  ): Promise<void> {
    const { resource } = grant;
    return this.audit.record(tx, {
      action,
      actor: auditActorOf(auth),
      target: { type: 'repository', id: resource.repository.id },
      namespaceId: resource.namespaceId,
      repositoryId: resource.repository.id,
      client,
      metadata: { repository: resource.label, ...metadata },
    });
  }
}
