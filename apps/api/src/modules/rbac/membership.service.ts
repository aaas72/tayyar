import { ConflictException, ForbiddenException, Injectable, NotFoundException } from '@nestjs/common';
import type { Member } from '@tayyar/shared';
import type { ClientContext } from '../../core/http/client-context.js';
import { PrismaService, type Db } from '../../core/prisma/prisma.service.js';
import { AuditService, type AuditAction } from '../audit/audit.service.js';
import { auditActorOf, type AuthContext } from '../auth/auth.decorators.js';
import { decide, type Memberships, type ResourceContext } from './access-policy.js';
import { checkMemberChange } from './member-rules.js';
import type { ResourceGrant } from './permission.guard.js';
import type { Role } from './permissions.js';

type Scope =
  | { kind: 'project'; projectId: string }
  | { kind: 'repository'; repositoryId: string; ownerUserId: string | null };

const ACTIONS = {
  project: { added: 'member.added', changed: 'member.role_changed', removed: 'member.removed' },
  repository: { added: 'collaborator.added', changed: 'collaborator.role_changed', removed: 'collaborator.removed' },
} as const satisfies Record<string, Record<string, AuditAction>>;

interface MemberRow {
  userId: string;
  role: Role;
  createdAt: Date;
  user: { username: string; displayName: string; status: Member['status'] };
}

const toMember = (row: MemberRow): Member => ({
  userId: row.userId,
  username: row.user.username,
  displayName: row.user.displayName,
  status: row.user.status,
  role: row.role,
  grantedAt: row.createdAt.toISOString(),
});

const userSelect = { user: { select: { username: true, displayName: true, status: true } } } as const;

/**
 * Sole owner of project_members and repository_members (SYSTEM_ARCHITECTURE
 * §5.2). Every change runs after PermissionGuard and checks the same
 * decision again (defence in depth, §5.3/4), then the ADR-038 rules, in one
 * transaction with its audit record.
 */
@Injectable()
export class MembershipService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly audit: AuditService,
  ) {}

  /** The actor's own memberships for a resource (input of resolveAccess). */
  async membershipsOf(db: Db, userId: string, ctx: ResourceContext): Promise<Memberships> {
    const projectId = ctx.projectId;
    const [project, collaborator] = await Promise.all([
      projectId
        ? db.projectMember.findUnique({ where: { projectId_userId: { projectId, userId } }, select: { role: true } })
        : null,
      ctx.kind === 'repository'
        ? db.repositoryMember.findUnique({
            where: { repositoryId_userId: { repositoryId: ctx.repositoryId, userId } },
            select: { role: true },
          })
        : null,
    ]);
    return { projectRole: project?.role ?? null, collaboratorRole: collaborator?.role ?? null };
  }

  async list(grant: ResourceGrant): Promise<Member[]> {
    const scope = scopeOf(grant);
    const order = [{ role: 'asc' as const }, { user: { username: 'asc' as const } }];
    const rows =
      scope.kind === 'project'
        ? await this.prisma.projectMember.findMany({ where: { projectId: scope.projectId }, include: userSelect, orderBy: order })
        : await this.prisma.repositoryMember.findMany({
            where: { repositoryId: scope.repositoryId },
            include: userSelect,
            orderBy: order,
          });
    return rows.map(toMember);
  }

  add(grant: ResourceGrant, auth: AuthContext, username: string, role: Role, client: ClientContext): Promise<Member> {
    const scope = scopeOf(grant);
    return this.prisma.$transaction(async (tx) => {
      this.assertManage(grant);
      const target = await tx.user.findUnique({ where: { username }, select: { id: true, username: true, status: true } });
      if (!target) throw new NotFoundException('user_not_found');
      if (target.status !== 'ACTIVE') throw new ConflictException('user_not_active');
      if (scope.kind === 'repository' && target.id === scope.ownerUserId) {
        throw new ConflictException('owner_cannot_be_collaborator');
      }
      if (await this.find(tx, scope, target.id)) throw new ConflictException('already_member');
      this.assertRule(grant, auth, target.id, null, role);

      const data = { userId: target.id, role, grantedById: auth.user.id };
      const row =
        scope.kind === 'project'
          ? await tx.projectMember.create({ data: { ...data, projectId: scope.projectId }, include: userSelect })
          : await tx.repositoryMember.create({
              data: { ...data, role: role as Exclude<Role, 'OWNER'>, repositoryId: scope.repositoryId },
              include: userSelect,
            });
      await this.record(tx, grant, auth, ACTIONS[scope.kind].added, target, { role }, client);
      return toMember(row);
    });
  }

  changeRole(grant: ResourceGrant, auth: AuthContext, userId: string, role: Role, client: ClientContext): Promise<Member> {
    const scope = scopeOf(grant);
    return this.prisma.$transaction(async (tx) => {
      this.assertManage(grant);
      if (scope.kind === 'project') await this.lockOwners(tx, scope.projectId);
      const current = await this.find(tx, scope, userId);
      if (!current) throw new NotFoundException('not_a_member');
      if (current.role === role) return toMember(current);
      this.assertRule(grant, auth, userId, current.role, role);
      if (scope.kind === 'project' && current.role === 'OWNER') await this.assertAnotherOwner(tx, scope.projectId, userId);

      const row =
        scope.kind === 'project'
          ? await tx.projectMember.update({
              where: { projectId_userId: { projectId: scope.projectId, userId } },
              data: { role },
              include: userSelect,
            })
          : await tx.repositoryMember.update({
              where: { repositoryId_userId: { repositoryId: scope.repositoryId, userId } },
              data: { role: role as Exclude<Role, 'OWNER'> },
              include: userSelect,
            });
      const target = { id: userId, username: current.user.username };
      await this.record(tx, grant, auth, ACTIONS[scope.kind].changed, target, { role, previousRole: current.role }, client);
      return toMember(row);
    });
  }

  remove(grant: ResourceGrant, auth: AuthContext, userId: string, client: ClientContext): Promise<void> {
    const scope = scopeOf(grant);
    return this.prisma.$transaction(async (tx) => {
      const self = userId === auth.user.id;
      if (!self) this.assertManage(grant);
      if (scope.kind === 'project') await this.lockOwners(tx, scope.projectId);
      const current = await this.find(tx, scope, userId);
      if (!current) throw new NotFoundException('not_a_member');
      this.assertRule(grant, auth, userId, current.role, null);
      if (scope.kind === 'project' && current.role === 'OWNER') await this.assertAnotherOwner(tx, scope.projectId, userId);

      if (scope.kind === 'project') {
        await tx.projectMember.delete({ where: { projectId_userId: { projectId: scope.projectId, userId } } });
      } else {
        await tx.repositoryMember.delete({ where: { repositoryId_userId: { repositoryId: scope.repositoryId, userId } } });
      }
      const target = { id: userId, username: current.user.username };
      await this.record(tx, grant, auth, ACTIONS[scope.kind].removed, target, { previousRole: current.role, self }, client);
    });
  }

  /** Second check of the guard's decision before any write. */
  private assertManage(grant: ResourceGrant): void {
    const decision = decide(grant.access, 'member.manage');
    if (decision === 'allow' || (decision === 'needs_reason' && grant.override)) return;
    throw decision === 'hidden' ? new NotFoundException('not_found') : new ForbiddenException('insufficient_permission');
  }

  private assertRule(grant: ResourceGrant, auth: AuthContext, targetId: string, current: Role | null, next: Role | null) {
    const result = checkMemberChange({
      actorRole: grant.access.role,
      override: grant.override !== null,
      current,
      next,
      self: targetId === auth.user.id,
    });
    if (result !== 'ok') throw new ForbiddenException(result);
  }

  private async find(db: Db, scope: Scope, userId: string): Promise<MemberRow | null> {
    return scope.kind === 'project'
      ? db.projectMember.findUnique({ where: { projectId_userId: { projectId: scope.projectId, userId } }, include: userSelect })
      : db.repositoryMember.findUnique({
          where: { repositoryId_userId: { repositoryId: scope.repositoryId, userId } },
          include: userSelect,
        });
  }

  /**
   * Serialises every change that could touch the project's OWNERs
   * (DATABASE_DESIGN §6b.2): two concurrent demotions of the last two
   * OWNERs cannot both pass.
   */
  private async lockOwners(tx: Db, projectId: string): Promise<void> {
    await tx.$queryRaw`
      SELECT 1 FROM project_members
      WHERE project_id = ${projectId}::uuid AND role = 'OWNER'
      FOR UPDATE`;
  }

  /** ADR-038 §3: at least one ACTIVE owner must remain besides `exceptUserId`. */
  private async assertAnotherOwner(tx: Db, projectId: string, exceptUserId: string): Promise<void> {
    const others = await tx.projectMember.count({
      where: { projectId, role: 'OWNER', userId: { not: exceptUserId }, user: { status: 'ACTIVE' } },
    });
    if (others === 0) throw new ConflictException('last_owner');
  }

  private record(
    tx: Db,
    grant: ResourceGrant,
    auth: AuthContext,
    action: AuditAction,
    target: { id: string; username: string },
    details: Record<string, string | boolean>,
    client: ClientContext,
  ): Promise<void> {
    const { resource } = grant;
    return this.audit.record(tx, {
      action,
      actor: auditActorOf(auth),
      target: { type: 'user', id: target.id },
      namespaceId: resource.namespaceId,
      repositoryId: resource.ctx.kind === 'repository' ? resource.ctx.repositoryId : undefined,
      adminOverride: grant.override !== null,
      client,
      metadata: {
        resource: resource.label,
        username: target.username,
        ...details,
        ...(grant.override ? { reason: grant.override.reason } : {}),
      },
    });
  }
}

function scopeOf(grant: ResourceGrant): Scope {
  const ctx = grant.resource.ctx;
  if (ctx.kind === 'project') return { kind: 'project', projectId: ctx.projectId };
  if (ctx.kind === 'repository') return { kind: 'repository', repositoryId: ctx.repositoryId, ownerUserId: ctx.ownerUserId };
  throw new Error('memberships are managed on projects and repositories only');
}
