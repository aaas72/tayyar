import { Injectable } from '@nestjs/common';
import type { AuditActorType, Prisma } from '../../generated/prisma/client.js';
import type { ClientContext } from '../../core/http/client-context.js';
import type { Db } from '../../core/prisma/prisma.service.js';

/**
 * Audit actions (SECURITY_ARCHITECTURE §8). An ADMIN management action on a
 * resource they do not belong to is recorded under its own action with
 * adminOverride = true and the reason in metadata ("admin.override").
 */
export const AUDIT_ACTIONS = [
  'auth.login.succeeded',
  'auth.login.failed',
  'auth.logout',
  'auth.mfa.verified',
  'auth.mfa.failed',
  'auth.mfa.enabled',
  'auth.mfa.disabled',
  'auth.mfa.reset',
  'auth.mfa.recovery_code_used',
  'auth.mfa.recovery_codes_regenerated',
  'auth.password.changed',
  'auth.password.reset',
  'auth.password.reset_issued',
  'auth.password.reset_requested',
  'auth.password.set_by_admin',
  'auth.activation_issued',
  'session.revoked',
  'pat.created',
  'pat.revoked',
  'pat.used',
  'device_link.issued',
  'device_link.used',
  'deploy_target.link_issued',
  'deploy_target.connected',
  'deploy_target.revoked',
  'user.created',
  'user.suspended',
  'user.reactivated',
  'user.role_changed',
  'user.deleted',
  'project.created',
  'member.added',
  'member.role_changed',
  'member.removed',
  'collaborator.added',
  'collaborator.role_changed',
  'collaborator.removed',
  'admin.repository.accessed',
  'repository.created',
  'repository.updated',
  'repository.secret_scan_changed',
  'repository.template_changed',
  'repository.archived',
  'repository.unarchived',
  'repository.transferred',
  'repository.deleted',
  'repository.restored',
  'repository.purged',
  'project.updated',
  'project.deleted',
  'git.push',
  'git.push.attempted',
  'git.push.rejected',
  'git.push.secret_scan_incomplete',
  'ssh_key.added',
  'ssh_key.removed',
  'branch.created',
  'branch.deleted',
  'repository.file_committed',
  'repository.file_commit_refused',
  'pull_request.created',
  'pull_request.updated',
  'pull_request.closed',
  'pull_request.reopened',
  'pull_request.merged',
  'pull_request.reviewers_changed',
  'pull_request.suggestions_applied',
  'pull_request.code_owners_requested',
  'security_advisories.imported',
  'security_alert.dismissed',
  'security_alert.reopened',
  'pull_request.comment_deleted',
  'pull_request.reviewed',
  'pull_request.review_dismissed',
  'pull_request.review_comment_deleted',
  'issue.created',
  'issue.updated',
  'issue.closed',
  'issue.reopened',
  'issue.comment_deleted',
  'label.created',
  'label.updated',
  'label.deleted',
  'branch_protection.created',
  'branch_protection.updated',
  'branch_protection.deleted',
  'tag.created',
  'tag.deleted',
  'release.created',
  'release.updated',
  'release.published',
  'release.deleted',
  'ci.run.rerun',
  'ci.run.cancelled',
  'ci.secret.created',
  'ci.secret.updated',
  'ci.secret.deleted',
  'pages.enabled',
  'pages.updated',
  'pages.disabled',
  'pages.build_activated',
  'admin.pages_suspended',
  'admin.pages_resumed',
  'audit.verified',
  'audit.exported',
  'admin.email.test',
  'admin.ci_settings.updated',
  'maintenance.reconcile',
  'maintenance.repositories',
  'maintenance.fsck',
  'maintenance.restore',
  'system.alert.opened',
  'system.alert.resolved',
  'system.mfa.rekeyed',
  'code_search.rebuild_requested',
] as const;
export type AuditAction = (typeof AUDIT_ACTIONS)[number];

export type AuditActor =
  | { type: 'USER' | 'TOKEN' | 'SSH_KEY'; id: string; username: string }
  | { type: 'SYSTEM' }
  /** Login attempts for unknown users: only the typed name, no id. */
  | { type: 'USER'; id: null; username: string };

export interface AuditEvent {
  action: AuditAction;
  actor: AuditActor;
  target?: { type: 'user' | 'session' | 'pat' | 'ssh_key' | 'project' | 'repository' | 'pull_request' | 'release' | 'issue' | 'label' | 'ci_run' | 'security_alert' | 'deploy_target'; id: string };
  /** resource links (no FK: the record outlives the resource) */
  namespaceId?: string;
  repositoryId?: string;
  adminOverride?: boolean;
  client?: ClientContext;
  metadata?: Record<string, Prisma.InputJsonValue>;
}

/**
 * Key names that must never reach the audit log (SECURITY §8: no passwords,
 * tokens, cookies or TOTP codes). Matching is on the name, case-insensitive,
 * at any depth; a hit is a programming error and the write fails, which also
 * fails the business transaction around it.
 */
const FORBIDDEN_KEY = /pass(word|wd)?|secret|token|cookie|otp|^code$|recovery_?code$|authorization|hash/i;

export class AuditMetadataError extends Error {}

export function assertSafeMetadata(value: unknown, path = 'metadata'): void {
  if (Array.isArray(value)) {
    value.forEach((item, i) => assertSafeMetadata(item, `${path}[${i}]`));
    return;
  }
  if (value !== null && typeof value === 'object') {
    for (const [key, inner] of Object.entries(value)) {
      if (FORBIDDEN_KEY.test(key)) throw new AuditMetadataError(`forbidden audit metadata key: ${path}.${key}`);
      assertSafeMetadata(inner, `${path}.${key}`);
    }
  }
}

@Injectable()
export class AuditService {
  /**
   * Writes one audit record using the caller's client. Pass the transaction
   * client of the business operation so both commit or neither does
   * (SECURITY §8). Only SELECT/INSERT are granted on the table.
   */
  async record(db: Db, event: AuditEvent): Promise<void> {
    const metadata = event.metadata ?? {};
    assertSafeMetadata(metadata);
    const actor = event.actor;
    await db.auditLog.create({
      data: {
        action: event.action,
        actorType: actor.type as AuditActorType,
        actorId: actor.type === 'SYSTEM' ? null : actor.id,
        actorUsername: actor.type === 'SYSTEM' ? null : actor.username.slice(0, 64),
        adminOverride: event.adminOverride ?? false,
        targetType: event.target?.type ?? null,
        targetId: event.target?.id ?? null,
        namespaceId: event.namespaceId ?? null,
        repositoryId: event.repositoryId ?? null,
        ip: event.client?.ip ?? null,
        userAgent: event.client?.userAgent ?? null,
        requestId: event.client?.requestId ?? null,
        metadata,
      },
    });
  }
}
