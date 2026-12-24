import { BadRequestException, ConflictException, ForbiddenException, Inject, Injectable, NotFoundException } from '@nestjs/common';
import {
  DELETED_USER_DISPLAY_NAMES,
  type AdminUser,
  type CreateUserRequest,
  type CreateUserResponse,
  type DeleteUserRequest,
  type DeleteUserResponse,
  type IssuedLink,
  type LinkDelivery,
  type SystemRole,
  type UserList,
  type UserListFilter,
} from '@tayyar/shared';
import { Prisma, type User } from '../../generated/prisma/client.js';
import { CLOCK, type Clock } from '../../core/clock/clock.js';
import type { ClientContext } from '../../core/http/client-context.js';
import { PrismaService, type Db } from '../../core/prisma/prisma.service.js';
import { AuditService, type AuditActor } from '../audit/audit.service.js';
import { CredentialsService } from '../auth/credentials.service.js';
import { MfaService } from '../auth/mfa.service.js';
import { policyError } from '../auth/password-flow.service.js';
import { PasswordPolicyError, PasswordService } from '../auth/password.service.js';
import { RESET_TOKEN_TTL_MS, ResetTokenService } from '../auth/reset-token.service.js';
import { EmailOutboxService } from '../email/email-outbox.service.js';
import { SessionService, type SessionUser } from '../auth/session.service.js';
import { APP_CONFIG } from '../../core/config/config.module.js';
import type { AppConfig } from '../../core/config/env.js';
import { localeOr } from '../../core/i18n/server-text.js';

export const USER_PAGE_SIZE = 50;

type UserWithMfa = User & { mfaFactor: { confirmedAt: Date | null } | null };

export function toAdminUser(user: UserWithMfa): AdminUser {
  return {
    id: user.id,
    username: user.username,
    email: user.email,
    displayName: user.displayName,
    systemRole: user.systemRole,
    status: user.status,
    activated: user.passwordHash !== null,
    mfaEnabled: user.mfaFactor?.confirmedAt != null,
    lastLoginAt: user.lastLoginAt?.toISOString() ?? null,
    createdAt: user.createdAt.toISOString(),
  };
}

const WITH_MFA = { mfaFactor: { select: { confirmedAt: true } } } as const;

/** Name given to an anonymised account (ADR-077): valid user name, derived from the id. */
export const anonymousUsername = (userId: string): string => `silinmis-${userId.replace(/-/g, '').slice(-20)}`;

/** A row still points at the user (ON DELETE RESTRICT): they left a trace. */
function isForeignKeyViolation(error: unknown): boolean {
  if (error instanceof Prisma.PrismaClientKnownRequestError) return error.code === 'P2003';
  const cause = (error as { cause?: { code?: string } } | null)?.cause;
  return cause?.code === '23503';
}

/** Admin-only user management (PHASE_2_IMPLEMENTATION_PLAN §2, ADR-036). */
@Injectable()
export class AdminUsersService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly audit: AuditService,
    private readonly credentials: CredentialsService,
    private readonly resetTokens: ResetTokenService,
    private readonly mfa: MfaService,
    private readonly outbox: EmailOutboxService,
    private readonly passwords: PasswordService,
    private readonly sessions: SessionService,
    @Inject(CLOCK) private readonly clock: Clock,
    @Inject(APP_CONFIG) private readonly config: AppConfig,
  ) {}

  /**
   * ADR-053: issues the one-time link and sends it by e-mail when SMTP is set
   * up (unless the admin asks to see it); otherwise returns it to be shown.
   */
  private async deliverLink(
    tx: Db,
    user: { id: string; username: string; email: string },
    purpose: 'ACTIVATION' | 'RESET',
    adminId: string,
    delivery: LinkDelivery | undefined,
  ): Promise<IssuedLink> {
    if (delivery === 'email' && !this.outbox.enabled) throw new ConflictException('email_disabled');
    const link = await this.resetTokens.issue(tx, user.id, purpose, adminId);
    if (delivery !== 'link' && this.outbox.enabled) {
      const token = new URL(link.url).hash.replace(/^#token=/, '');
      await this.outbox.enqueue(tx, {
        template: 'account_link',
        to: user.email,
        recipientId: user.id,
        payload: { username: user.username, purpose, hours: RESET_TOKEN_TTL_MS / 3_600_000 },
        secret: token,
      });
      return { purpose, expiresAt: link.expiresAt, emailedTo: user.email, url: null };
    }
    return { purpose, expiresAt: link.expiresAt, emailedTo: null, url: link.url };
  }

  async list(q: string | undefined, page: number, filter?: UserListFilter): Promise<UserList> {
    const search: Prisma.UserWhereInput = q
      ? {
          OR: [
            { username: { contains: q.toLowerCase() } },
            { email: { contains: q.toLowerCase() } },
            { displayName: { contains: q, mode: 'insensitive' } },
          ],
        }
      : {};
    const FILTERS: Record<UserListFilter, Prisma.UserWhereInput> = {
      active: { status: 'ACTIVE', passwordHash: { not: null } },
      invited: { status: 'ACTIVE', passwordHash: null },
      suspended: { status: 'SUSPENDED' },
    };
    // Deleted (anonymised, ADR-077) accounts are not listed.
    const listed: Prisma.UserWhereInput = { AND: [search, { status: { not: 'DEACTIVATED' } }] };
    const where: Prisma.UserWhereInput = filter ? { AND: [listed, FILTERS[filter]] } : listed;
    const [items, total, all, active, invited, suspended] = await this.prisma.$transaction([
      this.prisma.user.findMany({
        where,
        include: WITH_MFA,
        orderBy: { username: 'asc' },
        skip: (page - 1) * USER_PAGE_SIZE,
        take: USER_PAGE_SIZE,
      }),
      this.prisma.user.count({ where }),
      this.prisma.user.count({ where: listed }),
      this.prisma.user.count({ where: { AND: [search, FILTERS.active] } }),
      this.prisma.user.count({ where: { AND: [search, FILTERS.invited] } }),
      this.prisma.user.count({ where: { AND: [search, FILTERS.suspended] } }),
    ]);
    return { items: items.map(toAdminUser), page, pageSize: USER_PAGE_SIZE, total, counts: { all, active, invited, suspended } };
  }

  /**
   * Creates the user, their personal namespace and an activation link in one
   * transaction. The user has no password until they open the link.
   */
  async create(admin: SessionUser, input: CreateUserRequest, client: ClientContext): Promise<CreateUserResponse> {
    try {
      return await this.prisma.$transaction(async (tx) => {
        const clash = await tx.user.findFirst({
          where: { OR: [{ username: input.username }, { email: input.email }] },
          select: { username: true },
        });
        if (clash) throw new ConflictException(clash.username === input.username ? 'username_taken' : 'email_taken');
        if (await tx.namespace.findUnique({ where: { path: input.username }, select: { id: true } })) {
          throw new ConflictException('username_taken');
        }
        const { delivery, ...fields } = input;
        const user = await tx.user.create({
          data: { ...fields, createdById: admin.id },
          include: WITH_MFA,
        });
        await tx.namespace.create({ data: { path: user.username, kind: 'USER', userId: user.id } });
        const link = await this.deliverLink(tx, user, 'ACTIVATION', admin.id, delivery);
        const actor = this.actor(admin);
        await this.audit.record(tx, {
          action: 'user.created',
          actor,
          target: { type: 'user', id: user.id },
          client,
          metadata: { username: user.username, systemRole: user.systemRole },
        });
        await this.audit.record(tx, {
          action: 'auth.activation_issued',
          actor,
          target: { type: 'user', id: user.id },
          client,
          metadata: { expiresAt: link.expiresAt, delivery: link.emailedTo ? 'email' : 'link' },
        });
        return { user: toAdminUser(user), link };
      });
    } catch (error) {
      // Concurrent create of the same name: the unique index decides.
      if (error instanceof Prisma.PrismaClientKnownRequestError && error.code === 'P2002') {
        throw new ConflictException('username_or_email_taken');
      }
      throw error;
    }
  }

  /**
   * Suspension ends every credential immediately (SECURITY §5.3): sessions and
   * PATs are revoked, SSH keys deleted (ADR-057: a key an attacker added must
   * not come back with the reactivation). Fingerprints go to the audit record.
   */
  async suspend(admin: SessionUser, userId: string, reason: string | undefined, client: ClientContext): Promise<AdminUser> {
    this.refuseSelf(admin, userId);
    return this.prisma.$transaction(async (tx) => {
      const user = await this.find(tx, userId);
      if (user.status === 'SUSPENDED') return toAdminUser(user);
      const updated = await tx.user.update({
        where: { id: userId },
        data: { status: 'SUSPENDED', suspendedAt: this.clock.now() },
        include: WITH_MFA,
      });
      const revoked = await this.credentials.revokeAll(tx, userId, 'suspended');
      const deletedSshKeys = await this.credentials.deleteSshKeys(tx, userId);
      await this.audit.record(tx, {
        action: 'user.suspended',
        actor: this.actor(admin),
        target: { type: 'user', id: userId },
        client,
        metadata: {
          ...(reason ? { reason } : {}),
          revokedSessions: revoked.sessions,
          revokedPats: revoked.tokens,
          deletedSshKeys,
        },
      });
      return toAdminUser(updated);
    });
  }

  /** Lifts the suspension; credentials revoked by it stay revoked and deleted SSH keys stay deleted. */
  async reactivate(admin: SessionUser, userId: string, client: ClientContext): Promise<AdminUser> {
    this.refuseSelf(admin, userId);
    return this.prisma.$transaction(async (tx) => {
      const user = await this.find(tx, userId);
      if (user.status === 'ACTIVE') return toAdminUser(user);
      const updated = await tx.user.update({
        where: { id: userId },
        data: { status: 'ACTIVE', suspendedAt: null, failedLoginCount: 0, lockedUntil: null },
        include: WITH_MFA,
      });
      await this.audit.record(tx, {
        action: 'user.reactivated',
        actor: this.actor(admin),
        target: { type: 'user', id: userId },
        client,
      });
      return toAdminUser(updated);
    });
  }

  /**
   * Changes the system role and ends the target's sessions, so the new role
   * (and, for ADMIN/AUDITOR, the MFA requirement) applies from the next login.
   */
  async changeRole(admin: SessionUser, userId: string, role: SystemRole, client: ClientContext): Promise<AdminUser> {
    this.refuseSelf(admin, userId);
    return this.prisma.$transaction(async (tx) => {
      const user = await this.find(tx, userId);
      if (user.systemRole === role) return toAdminUser(user);
      const updated = await tx.user.update({ where: { id: userId }, data: { systemRole: role }, include: WITH_MFA });
      await this.credentials.revokeAll(tx, userId, 'role_changed');
      await this.audit.record(tx, {
        action: 'user.role_changed',
        actor: this.actor(admin),
        target: { type: 'user', id: userId },
        client,
        metadata: { from: user.systemRole, to: role },
      });
      return toAdminUser(updated);
    });
  }

  /**
   * ADR-031: one-time link, earlier links revoked. A user who never set a
   * password gets a new activation link instead.
   */
  async issuePasswordReset(admin: SessionUser, userId: string, delivery: LinkDelivery | undefined, client: ClientContext): Promise<IssuedLink> {
    this.refuseSelf(admin, userId);
    return this.prisma.$transaction(async (tx) => {
      const user = await this.find(tx, userId);
      if (user.status !== 'ACTIVE') throw new ConflictException('user_not_active');
      const purpose = user.passwordHash === null ? 'ACTIVATION' : 'RESET';
      const link = await this.deliverLink(tx, user, purpose, admin.id, delivery);
      await this.audit.record(tx, {
        action: purpose === 'RESET' ? 'auth.password.reset_issued' : 'auth.activation_issued',
        actor: this.actor(admin),
        target: { type: 'user', id: userId },
        client,
        metadata: { expiresAt: link.expiresAt, delivery: link.emailedTo ? 'email' : 'link' },
      });
      return link;
    });
  }

  /**
   * SECURITY §5.2 MFA recovery: lost device and codes. Another ADMIN does it
   * after an out-of-band identity check; the reason is mandatory. All
   * sessions and PATs end. A user in an MFA-required role must enroll again
   * at the next login (MFA_ENROLLMENT).
   */
  async resetMfa(admin: SessionUser, userId: string, reason: string, client: ClientContext): Promise<AdminUser> {
    this.refuseSelf(admin, userId);
    return this.prisma.$transaction(async (tx) => {
      const user = await this.find(tx, userId);
      const removed = await this.mfa.remove(tx, userId);
      if (!removed) throw new ConflictException('mfa_not_enabled');
      const revoked = await this.credentials.revokeAll(tx, userId, 'mfa_reset');
      await this.audit.record(tx, {
        action: 'auth.mfa.reset',
        actor: this.actor(admin),
        target: { type: 'user', id: userId },
        adminOverride: true,
        client,
        metadata: { reason, revokedSessions: revoked.sessions, revokedPats: revoked.tokens },
      });
      return toAdminUser({ ...user, mfaFactor: null });
    });
  }

  /**
   * ADR-077: an ADMIN sets another user's password. The shared policy applies;
   * the user's sessions end and unused links stop working. A user who never
   * activated becomes able to sign in. PATs and SSH keys stay (the account is
   * not in doubt, unlike a reset). The user is told by e-mail when SMTP is on;
   * the password itself is never stored, logged or sent.
   */
  async setPassword(admin: SessionUser, userId: string, password: string, client: ClientContext): Promise<AdminUser> {
    this.refuseSelf(admin, userId);
    const target = await this.find(this.prisma, userId);
    if (target.status !== 'ACTIVE') throw new ConflictException('user_not_active');
    try {
      this.passwords.assertPolicy(password, target);
    } catch (error) {
      if (error instanceof PasswordPolicyError) throw policyError(error);
      throw error;
    }
    const passwordHash = await this.passwords.hash(password);
    return this.prisma.$transaction(async (tx) => {
      const user = await this.find(tx, userId);
      if (user.status !== 'ACTIVE') throw new ConflictException('user_not_active');
      const now = this.clock.now();
      const activated = user.passwordHash === null;
      const updated = await tx.user.update({
        where: { id: userId },
        data: { passwordHash, passwordChangedAt: now, failedLoginCount: 0, lockedUntil: null },
        include: WITH_MFA,
      });
      await tx.passwordResetToken.updateMany({ where: { userId, usedAt: null, revokedAt: null }, data: { revokedAt: now } });
      const revokedSessions = await this.sessions.revokeAllForUser(tx, userId, 'password_set');
      if (this.outbox.enabled) {
        await this.outbox.enqueue(tx, { template: 'password_set', to: user.email, recipientId: userId, payload: { username: user.username, activated } });
      }
      await this.audit.record(tx, {
        action: 'auth.password.set_by_admin',
        actor: this.actor(admin),
        target: { type: 'user', id: userId },
        client,
        metadata: { activated, revokedSessions },
      });
      return toAdminUser(updated);
    });
  }

  /**
   * ADR-077: deletes a user. First tries to remove the row outright, which the
   * database allows only if nothing they did points at them (ON DELETE
   * RESTRICT on authorship, audit and the like). If something does, the
   * account is anonymised instead: name and e-mail replaced, every credential
   * gone, status DEACTIVATED; their work stays under the placeholder name and
   * the old personal namespace path stays reserved (DATABASE_DESIGN §7).
   */
  async deleteUser(admin: SessionUser, userId: string, input: DeleteUserRequest, client: ClientContext): Promise<DeleteUserResponse> {
    this.refuseSelf(admin, userId);
    try {
      await this.prisma.$transaction(async (tx) => {
        const user = await this.prepareDelete(tx, userId, input.confirm);
        const detached = await this.detach(tx, userId);
        await tx.namespace.deleteMany({ where: { userId } });
        await tx.user.delete({ where: { id: userId } });
        await this.recordDeleted(tx, admin, user, 'removed', input.reason, { ...detached }, client);
      });
      return { outcome: 'removed' };
    } catch (error) {
      if (!isForeignKeyViolation(error)) throw error;
    }
    return this.prisma.$transaction(async (tx) => {
      const user = await this.prepareDelete(tx, userId, input.confirm);
      const detached = await this.detach(tx, userId);
      const revoked = await this.credentials.revokeAll(tx, userId, 'user_deleted');
      const deletedSshKeys = await this.credentials.deleteSshKeys(tx, userId);
      await this.mfa.remove(tx, userId);
      const now = this.clock.now();
      await tx.passwordResetToken.updateMany({ where: { userId, usedAt: null, revokedAt: null }, data: { revokedAt: now } });
      await tx.pagesSession.deleteMany({ where: { userId } });
      await tx.deviceLinkCode.deleteMany({ where: { userId } });
      await tx.pagesAuthCode.deleteMany({ where: { userId } });
      await tx.emailOutbox.deleteMany({ where: { recipientId: userId, sentAt: null } });
      const username = anonymousUsername(userId);
      await tx.user.update({
        where: { id: userId },
        data: {
          username,
          email: `${username}@deleted.invalid`,
          displayName: DELETED_USER_DISPLAY_NAMES[localeOr(admin.locale, this.config.TAYYAR_DEFAULT_LOCALE)],
          passwordHash: null,
          status: 'DEACTIVATED',
          suspendedAt: user.suspendedAt ?? now,
          failedLoginCount: 0,
          lockedUntil: null,
          emailNotifications: false,
          emailMentions: false,
        },
      });
      await this.recordDeleted(
        tx,
        admin,
        user,
        'anonymized',
        input.reason,
        { ...detached, revokedSessions: revoked.sessions, revokedPats: revoked.tokens, deletedSshKeys },
        client,
      );
      return { outcome: 'anonymized' as const };
    });
  }

  /** Checks shared by both ways of deleting; serialised on the user row. */
  private async prepareDelete(tx: Db, userId: string, confirm: string): Promise<UserWithMfa> {
    await tx.$executeRaw`SELECT 1 FROM users WHERE id = ${userId}::uuid FOR UPDATE`;
    const user = await this.find(tx, userId);
    if (user.status === 'DEACTIVATED') throw new NotFoundException('user_not_found');
    if (confirm !== user.username) throw new BadRequestException('confirmation_mismatch');
    const repositories = await tx.repository.count({ where: { namespace: { userId }, deletedAt: null } });
    if (repositories > 0) throw new ConflictException({ message: 'user_has_repositories', count: repositories });
    // ADR-038 §3: a project always keeps an active OWNER.
    const owned = await tx.projectMember.findMany({
      where: { userId, role: 'OWNER', project: { deletedAt: null } },
      select: { projectId: true, project: { select: { namespace: { select: { path: true } } } } },
    });
    for (const o of owned) {
      const others = await tx.projectMember.count({
        where: { projectId: o.projectId, role: 'OWNER', userId: { not: userId }, user: { status: 'ACTIVE' } },
      });
      if (others === 0) throw new ConflictException({ message: 'last_project_owner', project: o.project.namespace?.path ?? null });
    }
    return user;
  }

  /** What others gave the user (memberships, assignments, pending review requests) and their inbox. */
  private async detach(tx: Db, userId: string): Promise<Record<string, number>> {
    const projects = await tx.projectMember.deleteMany({ where: { userId } });
    const repositories = await tx.repositoryMember.deleteMany({ where: { userId } });
    const assignments = await tx.issueAssignee.deleteMany({ where: { userId } });
    const reviewRequests = await tx.pullRequestReviewer.deleteMany({ where: { userId, pullRequest: { state: 'OPEN' } } });
    await tx.notification.deleteMany({ where: { userId } });
    await tx.mention.deleteMany({ where: { userId } });
    return {
      removedProjectMemberships: projects.count,
      removedCollaborations: repositories.count,
      removedAssignments: assignments.count,
      removedReviewRequests: reviewRequests.count,
    };
  }

  private async recordDeleted(
    tx: Db,
    admin: SessionUser,
    user: UserWithMfa,
    outcome: DeleteUserResponse['outcome'],
    reason: string | undefined,
    counts: Record<string, number | string[]>,
    client: ClientContext,
  ): Promise<void> {
    await this.audit.record(tx, {
      action: 'user.deleted',
      actor: this.actor(admin),
      target: { type: 'user', id: user.id },
      client,
      metadata: { username: user.username, outcome, ...(reason ? { reason } : {}), ...counts },
    });
  }

  private async find(db: Db, userId: string): Promise<UserWithMfa> {
    const user = await db.user.findUnique({ where: { id: userId }, include: WITH_MFA });
    if (!user) throw new NotFoundException('user_not_found');
    return user;
  }

  /** An ADMIN cannot suspend, demote or reset themselves (no lock-out, 4-eyes). */
  private refuseSelf(admin: SessionUser, userId: string): void {
    if (admin.id === userId) throw new ForbiddenException('self_action_not_allowed');
  }

  private actor(admin: SessionUser): AuditActor {
    return { type: 'USER', id: admin.id, username: admin.username };
  }
}
