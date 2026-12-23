import { Inject, Injectable } from '@nestjs/common';
import type { AccessInfo } from '@tayyar/shared';
import { CLOCK, type Clock } from '../../core/clock/clock.js';
import type { ClientContext } from '../../core/http/client-context.js';
import { PrismaService } from '../../core/prisma/prisma.service.js';
import type { SystemRole } from '../../generated/prisma/client.js';
import { AuditService, type AuditActor } from '../audit/audit.service.js';
import { auditActorOf, credentialIdOf, type AuthContext } from '../auth/auth.decorators.js';
import { resolveAccess, type Access, type Actor, type ResourceContext } from './access-policy.js';
import { MembershipService } from './membership.service.js';
import type { ResolvedResource } from './permission.guard.js';

export const actorOf = (auth: AuthContext): Actor => ({ userId: auth.user.id, systemRole: auth.user.systemRole });

/** Who reads a repository, independent of how they authenticated (session, PAT, SSH key). */
export interface Principal {
  /** session, PAT or SSH key id: one access record per credential and day */
  credentialId: string;
  actor: Extract<AuditActor, { id: string }>;
  systemRole: SystemRole;
}

export const principalOf = (auth: AuthContext): Principal => ({
  credentialId: credentialIdOf(auth),
  actor: auditActorOf(auth) as Principal['actor'],
  systemRole: auth.user.systemRole,
});

export const accessInfo = (access: Access): AccessInfo => ({
  role: access.role,
  viaSystemRole: access.viaSystemRole,
  permissions: [...access.permissions].sort(),
  overridePermissions: [...access.overridePermissions].sort(),
});

/** AccessPolicy with I/O: loads the actor's memberships, then decides. */
@Injectable()
export class AccessService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly memberships: MembershipService,
    private readonly audit: AuditService,
    @Inject(CLOCK) private readonly clock: Clock,
  ) {}

  async resolve(actor: Actor, ctx: ResourceContext): Promise<Access> {
    return resolveAccess(actor, ctx, await this.memberships.membershipsOf(this.prisma, actor.userId, ctx));
  }

  /**
   * ADMIN/AUDITOR reading a repository they do not belong to: one
   * admin.repository.accessed record per credential, repository and UTC day
   * (SECURITY §4.1). The mark insert decides; concurrent requests write once.
   */
  async recordSystemAccess(who: AuthContext | Principal, resource: ResolvedResource, client: ClientContext): Promise<void> {
    const principal = 'credentialId' in who ? who : principalOf(who);
    if (resource.ctx.kind !== 'repository') return;
    const { repositoryId } = resource.ctx;
    const now = this.clock.now();
    const day = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate()));
    await this.prisma.$transaction(async (tx) => {
      const { count } = await tx.adminAccessMark.createMany({
        data: [{ credentialId: principal.credentialId, repositoryId, day }],
        skipDuplicates: true,
      });
      if (count === 0) return;
      await this.audit.record(tx, {
        action: 'admin.repository.accessed',
        actor: principal.actor,
        target: { type: 'repository', id: repositoryId },
        namespaceId: resource.namespaceId,
        repositoryId,
        client,
        metadata: { repository: resource.label, systemRole: principal.systemRole },
      });
    });
  }
}
