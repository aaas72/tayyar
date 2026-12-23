import { Injectable } from '@nestjs/common';
import type { ClientContext } from '../../core/http/client-context.js';
import { PrismaService } from '../../core/prisma/prisma.service.js';
import type { SystemRole } from '../../generated/prisma/client.js';
import { AuditService, type AuditActor } from '../audit/audit.service.js';
import { RepoStorage } from '../git/repo-storage.js';
import { decide } from '../rbac/access-policy.js';
import { AccessService } from '../rbac/access.service.js';
import type { Permission } from '../rbac/permissions.js';
import { RepositoryResolver, type ResolvedRepository } from '../repositories/repository.resolver.js';

export type GitService = 'upload-pack' | 'receive-pack';
export type Transport = 'https' | 'ssh';

export interface TransportPrincipal {
  user: { id: string; username: string; systemRole: SystemRole };
  /** PAT id (HTTPS) or SSH key id */
  credential: { kind: 'pat' | 'ssh_key'; id: string };
}

export type TransportDecision =
  | { ok: true; repo: ResolvedRepository; gitDir: string }
  | { ok: false; status: 403 | 404; reason: 'not_found' | 'insufficient_permission' | 'archived' };

export const SERVICE_PERMISSION: Record<GitService, Permission> = {
  'upload-pack': 'repository.read',
  'receive-pack': 'repository.push',
};

export function transportActor(principal: TransportPrincipal): Extract<AuditActor, { id: string }> {
  return { type: principal.credential.kind === 'pat' ? 'TOKEN' : 'SSH_KEY', id: principal.user.id, username: principal.user.username };
}

/**
 * The one authorization point of HTTPS, SSH and hooks (GIT_ENGINE §8.3):
 * repository by path, AccessPolicy decision, system-role access audit and
 * `git.push.rejected` for refused pushes. A missing, deleted and hidden
 * repository give the same answer.
 */
@Injectable()
export class GitAccessService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly repositories: RepositoryResolver,
    private readonly access: AccessService,
    private readonly audit: AuditService,
    private readonly storage: RepoStorage,
  ) {}

  async authorize(
    principal: TransportPrincipal,
    namespace: string,
    slug: string,
    service: GitService,
    transport: Transport,
    client: ClientContext,
  ): Promise<TransportDecision> {
    const repo = await this.repositories.byPath(namespace, slug);
    if (!repo) return { ok: false, status: 404, reason: 'not_found' };
    const access = await this.access.resolve({ userId: principal.user.id, systemRole: principal.user.systemRole }, repo.ctx);
    const decision = decide(access, SERVICE_PERMISSION[service]);
    if (decision !== 'allow') {
      // ADMIN overrides need a reason; Git has no place for one, so they do not apply.
      const hidden = decision === 'hidden';
      const reason = hidden ? 'not_found' : repo.ctx.isArchived && access.role ? 'archived' : 'insufficient_permission';
      if (service === 'receive-pack') await this.recordRejected(principal, repo, transport, reason, client);
      return hidden ? { ok: false, status: 404, reason } : { ok: false, status: 403, reason };
    }
    if (access.viaSystemRole) {
      await this.access.recordSystemAccess(
        { credentialId: principal.credential.id, actor: transportActor(principal), systemRole: principal.user.systemRole },
        repo,
        client,
      );
    }
    return { ok: true, repo, gitDir: this.storage.pathFor(repo.repository.id) };
  }

  async recordRejected(
    principal: TransportPrincipal,
    repo: { repository: { id: string }; namespaceId: string; label: string },
    transport: Transport,
    reason: string,
    client: ClientContext | undefined,
    extra: Record<string, string | boolean | string[]> = {},
  ): Promise<void> {
    await this.audit.record(this.prisma, {
      action: 'git.push.rejected',
      actor: transportActor(principal),
      target: { type: 'repository', id: repo.repository.id },
      namespaceId: repo.namespaceId,
      repositoryId: repo.repository.id,
      client,
      metadata: { repository: repo.label, transport, reason, credential: principal.credential.kind, ...extra },
    });
  }
}
