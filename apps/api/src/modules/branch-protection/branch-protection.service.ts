import { ConflictException, ForbiddenException, Injectable, NotFoundException, UnprocessableEntityException } from '@nestjs/common';
import {
  PROTECTION_DEFAULTS,
  PROTECTION_RULE_LIMIT,
  effectiveProtection,
  matchesBranchPattern,
  protectionRefusal,
  type BranchChange,
  type BranchProtection,
  type BranchProtectionList,
  type CreateBranchProtection,
  type EffectiveProtection,
  type ProtectionRefusal,
  type ProtectionRole,
  type ProtectionRuleFields,
  type UpdateBranchProtection,
} from '@tayyar/shared';
import type { ClientContext } from '../../core/http/client-context.js';
import { PrismaService, type Db } from '../../core/prisma/prisma.service.js';
import { Prisma } from '../../generated/prisma/client.js';
import { AuditService } from '../audit/audit.service.js';
import { auditActorOf, type AuthContext } from '../auth/auth.decorators.js';
import { GitReader } from '../git/git-reader.js';
import { RepoStorage } from '../git/repo-storage.js';
import type { Role } from '../rbac/permissions.js';

const isUniqueViolation = (error: unknown) => error instanceof Prisma.PrismaClientKnownRequestError && error.code === 'P2002';

export type ProtectionRule = ProtectionRuleFields & { id: string; pattern: string };

/** What the rule API needs to know about the repository (from the grant). */
export interface ProtectionTarget {
  repository: { id: string };
  namespaceId: string;
  label: string;
}

/** Refusal messages for `git push` (ADR-043 §4); `ref` is the full ref name. */
export const PROTECTION_MESSAGES: Record<ProtectionRefusal, (ref: string, p: EffectiveProtection) => string> = {
  deletion: (ref) => `${ref}: protected branch, it cannot be deleted.`,
  force_push: (ref) => `${ref}: protected branch, force push is not allowed.`,
  pull_request_required: (ref) => `${ref}: protected branch, changes must go through a pull request.`,
  creation: (ref) => `${ref}: protected branch, changes must go through a pull request; only a Maintainer can create it.`,
  push_role: (ref, p) => `${ref}: protected branch, pushing needs the ${p.pushMinRole.charAt(0)}${p.pushMinRole.slice(1).toLowerCase()} role.`,
};

const FIELDS = Object.keys(PROTECTION_DEFAULTS) as Array<keyof ProtectionRuleFields>;

/**
 * Branch protection rules (ADR-043 §1-5). One decision for every way a
 * branch moves: pre-receive, the branch API and web merge all ask here.
 * Depends only on Git, the database and audit, so RefUpdates can use it.
 */
@Injectable()
export class BranchProtectionService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly audit: AuditService,
    private readonly reader: GitReader,
    private readonly storage: RepoStorage,
  ) {}

  async rules(db: Db, repositoryId: string): Promise<ProtectionRule[]> {
    const rows = await db.protectedBranch.findMany({ where: { repositoryId }, orderBy: [{ pattern: 'asc' }] });
    return rows.map((r) => ({
      id: r.id,
      pattern: r.pattern,
      requirePullRequest: r.requirePullRequest,
      requiredApprovals: r.requiredApprovals,
      dismissStaleApprovals: r.dismissStaleApprovals,
      blockOnChangesRequested: r.blockOnChangesRequested,
      allowForcePush: r.allowForcePush,
      allowDeletion: r.allowDeletion,
      pushMinRole: r.pushMinRole as ProtectionRole,
      mergeMinRole: r.mergeMinRole as ProtectionRole,
      requiredStatusChecks: r.requiredStatusChecks,
      requireCodeOwnerReview: r.requireCodeOwnerReview,
    }));
  }

  /**
   * Throws 403 `branch_protected` (with the reason) when the rules covering
   * `branch` refuse `change` for `role` (ADR-043 §4); the branch API uses it.
   */
  async assertChangeAllowed(db: Db, repositoryId: string, branch: string, change: BranchChange, role: Role | null): Promise<void> {
    const protection = await this.forBranch(db, repositoryId, branch);
    const reason = protectionRefusal(protection, change, role);
    if (reason) throw new ForbiddenException({ statusCode: 403, error: 'Forbidden', message: 'branch_protected', reason, patterns: protection!.patterns });
  }

  /** The combined rules covering `branch`; null = not protected. */
  async forBranch(db: Db, repositoryId: string, branch: string): Promise<EffectiveProtection | null> {
    return effectiveProtection(await this.rules(db, repositoryId), branch);
  }

  async list(target: ProtectionTarget): Promise<BranchProtectionList> {
    const rows = await this.prisma.protectedBranch.findMany({
      where: { repositoryId: target.repository.id },
      orderBy: [{ pattern: 'asc' }],
      include: { createdBy: { select: { username: true } } },
    });
    const branches = rows.length > 0 ? await this.branchNames(target.repository.id) : [];
    return {
      rules: rows.map(
        (r): BranchProtection => ({
          id: r.id,
          pattern: r.pattern,
          requirePullRequest: r.requirePullRequest,
          requiredApprovals: r.requiredApprovals,
          dismissStaleApprovals: r.dismissStaleApprovals,
          blockOnChangesRequested: r.blockOnChangesRequested,
          allowForcePush: r.allowForcePush,
          allowDeletion: r.allowDeletion,
          pushMinRole: r.pushMinRole as ProtectionRole,
          mergeMinRole: r.mergeMinRole as ProtectionRole,
          requiredStatusChecks: r.requiredStatusChecks,
      requireCodeOwnerReview: r.requireCodeOwnerReview,
          matchingBranches: branches.filter((b) => matchesBranchPattern(r.pattern, b)).length,
          createdBy: r.createdBy.username,
          createdAt: r.createdAt.toISOString(),
          updatedAt: r.updatedAt.toISOString(),
        }),
      ),
    };
  }

  async create(target: ProtectionTarget, auth: AuthContext, input: CreateBranchProtection, client: ClientContext): Promise<BranchProtection> {
    const fields = { ...PROTECTION_DEFAULTS, ...stripUndefined(input), pattern: input.pattern };
    const id = await this.write(async (tx) => {
      await this.lock(tx, target);
      if ((await tx.protectedBranch.count({ where: { repositoryId: target.repository.id } })) >= PROTECTION_RULE_LIMIT) {
        throw new UnprocessableEntityException('too_many_rules');
      }
      const row = await tx.protectedBranch.create({ data: { ...fields, repositoryId: target.repository.id, createdById: auth.user.id } });
      await this.record(tx, target, auth, 'branch_protection.created', client, { rule: row.id, pattern: row.pattern, after: pick(fields) });
      return row.id;
    });
    return this.one(target, id);
  }

  async update(target: ProtectionTarget, auth: AuthContext, id: string, input: UpdateBranchProtection, client: ClientContext): Promise<BranchProtection> {
    await this.write(async (tx) => {
      await this.lock(tx, target);
      const before = await tx.protectedBranch.findFirst({ where: { id, repositoryId: target.repository.id } });
      if (!before) throw new NotFoundException('rule_not_found');
      const changes = stripUndefined(input);
      const after = await tx.protectedBranch.update({ where: { id }, data: changes });
      const changed = (['pattern', ...FIELDS] as const).filter((k) => JSON.stringify(before[k]) !== JSON.stringify(after[k]));
      if (changed.length === 0) return;
      await this.record(tx, target, auth, 'branch_protection.updated', client, {
        rule: id,
        pattern: after.pattern,
        before: Object.fromEntries(changed.map((k) => [k, before[k]])),
        after: Object.fromEntries(changed.map((k) => [k, after[k]])),
      });
    });
    return this.one(target, id);
  }

  async remove(target: ProtectionTarget, auth: AuthContext, id: string, client: ClientContext): Promise<void> {
    await this.prisma.$transaction(async (tx) => {
      await this.lock(tx, target);
      const before = await tx.protectedBranch.findFirst({ where: { id, repositoryId: target.repository.id } });
      if (!before) throw new NotFoundException('rule_not_found');
      await tx.protectedBranch.delete({ where: { id } });
      await this.record(tx, target, auth, 'branch_protection.deleted', client, { rule: id, pattern: before.pattern, before: pick(before) });
    });
  }

  private async one(target: ProtectionTarget, id: string): Promise<BranchProtection> {
    const rule = (await this.list(target)).rules.find((r) => r.id === id);
    if (!rule) throw new NotFoundException('rule_not_found');
    return rule;
  }

  private async write<T>(fn: (tx: Db) => Promise<T>): Promise<T> {
    try {
      return await this.prisma.$transaction(fn);
    } catch (error) {
      if (isUniqueViolation(error)) throw new ConflictException('pattern_exists');
      throw error;
    }
  }

  /** Row lock: serialises rule changes (limit) and catches an archive or delete meanwhile. */
  private async lock(tx: Db, target: ProtectionTarget): Promise<void> {
    const [row] = await tx.$queryRaw<{ is_archived: boolean }[]>`
      SELECT is_archived FROM repositories WHERE id = ${target.repository.id}::uuid AND deleted_at IS NULL FOR UPDATE`;
    if (!row) throw new NotFoundException('not_found');
    if (row.is_archived) throw new ForbiddenException('repository_archived');
  }

  private async branchNames(repositoryId: string): Promise<string[]> {
    if (!(await this.storage.exists(repositoryId))) return [];
    const branches = await this.reader.listBranches(this.storage.pathFor(repositoryId));
    return branches.slice(0, 1000).map((b) => b.name);
  }

  private record(
    tx: Db,
    target: ProtectionTarget,
    auth: AuthContext,
    action: 'branch_protection.created' | 'branch_protection.updated' | 'branch_protection.deleted',
    client: ClientContext,
    metadata: Record<string, unknown>,
  ): Promise<void> {
    return this.audit.record(tx, {
      action,
      actor: auditActorOf(auth),
      target: { type: 'repository', id: target.repository.id },
      namespaceId: target.namespaceId,
      repositoryId: target.repository.id,
      client,
      metadata: { repository: target.label, ...metadata },
    });
  }
}

function stripUndefined<T extends object>(value: T): { [K in keyof T]: Exclude<T[K], undefined> } {
  return Object.fromEntries(Object.entries(value).filter(([, v]) => v !== undefined)) as { [K in keyof T]: Exclude<T[K], undefined> };
}

function pick(row: { [K in keyof ProtectionRuleFields]: unknown }): Record<string, unknown> {
  return Object.fromEntries(FIELDS.map((k) => [k, row[k]]));
}
