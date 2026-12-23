import { ConflictException, Inject, Injectable, NotFoundException, UnprocessableEntityException } from '@nestjs/common';
import { CI_SECRETS_MAX, CiSecretNameSchema, type CiSecret, type CiSecretList } from '@tayyar/shared';
import { APP_CONFIG } from '../../core/config/config.module.js';
import type { AppConfig } from '../../core/config/env.js';
import type { ClientContext } from '../../core/http/client-context.js';
import { PrismaService } from '../../core/prisma/prisma.service.js';
import { lockRepository } from '../issues/issue-support.js';
import type { Prisma } from '../../generated/prisma/client.js';
import { AuditService } from '../audit/audit.service.js';
import { auditActorOf, type AuthContext } from '../auth/auth.decorators.js';
import { USER_REF } from '../issues/issue-support.js';
import type { ResourceGrant } from '../rbac/permission.guard.js';
import type { ResolvedRepository } from '../repositories/repository.resolver.js';
import { encryptCiSecret } from './ci-secret-crypto.js';

type Grant = ResourceGrant<ResolvedRepository>;
const WITH_USER = { updatedBy: USER_REF } as const;
type Row = Prisma.CiSecretGetPayload<{ include: typeof WITH_USER }>;

/**
 * Repository CI secrets (ADR-060 §8): written, never read back. The value
 * is encrypted before it reaches the database and appears in no response
 * and no audit record (only the name).
 */
@Injectable()
export class CiSecretsService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly audit: AuditService,
    @Inject(APP_CONFIG) private readonly config: AppConfig,
  ) {}

  async list(grant: Grant): Promise<CiSecretList> {
    const rows = await this.prisma.ciSecret.findMany({ where: { repositoryId: grant.resource.repository.id }, include: WITH_USER, orderBy: { name: 'asc' } });
    return { items: rows.map(toDto), max: CI_SECRETS_MAX };
  }

  /** Creates or replaces; 201 semantics are the controller's. */
  async put(grant: Grant, auth: AuthContext, name: string, value: string, client: ClientContext): Promise<{ secret: CiSecret; created: boolean }> {
    const repositoryId = grant.resource.repository.id;
    const parsed = CiSecretNameSchema.safeParse(name);
    if (!parsed.success) throw new UnprocessableEntityException(parsed.error.issues[0]?.message ?? 'invalid_secret_name');
    const sealed = encryptCiSecret(this.config, repositoryId, name, value);
    return this.prisma.$transaction(async (tx) => {
      await lockRepository(tx, repositoryId);
      const existing = await tx.ciSecret.findUnique({ where: { repositoryId_name: { repositoryId, name } }, select: { id: true } });
      if (!existing && (await tx.ciSecret.count({ where: { repositoryId } })) >= CI_SECRETS_MAX) throw new ConflictException('ci_secret_limit');
      const row = existing
        ? await tx.ciSecret.update({ where: { id: existing.id }, data: { ...sealed, updatedById: auth.user.id }, include: WITH_USER })
        : await tx.ciSecret.create({ data: { repositoryId, name, ...sealed, updatedById: auth.user.id }, include: WITH_USER });
      await this.record(tx, grant, auth, existing ? 'ci.secret.updated' : 'ci.secret.created', name, client);
      return { secret: toDto(row), created: !existing };
    });
  }

  async remove(grant: Grant, auth: AuthContext, name: string, client: ClientContext): Promise<void> {
    const repositoryId = grant.resource.repository.id;
    await this.prisma.$transaction(async (tx) => {
      await lockRepository(tx, repositoryId);
      const { count } = await tx.ciSecret.deleteMany({ where: { repositoryId, name } });
      if (count === 0) throw new NotFoundException('ci_secret_not_found');
      await this.record(tx, grant, auth, 'ci.secret.deleted', name, client);
    });
  }

  private record(
    tx: Prisma.TransactionClient,
    grant: Grant,
    auth: AuthContext,
    action: 'ci.secret.created' | 'ci.secret.updated' | 'ci.secret.deleted',
    name: string,
    client: ClientContext,
  ): Promise<void> {
    const { resource } = grant;
    return this.audit.record(tx, {
      action,
      actor: auditActorOf(auth),
      target: { type: 'repository', id: resource.repository.id },
      namespaceId: resource.namespaceId,
      repositoryId: resource.repository.id,
      client,
      // the name only (§13); never the value
      metadata: { repository: resource.label, name },
    });
  }
}

function toDto(row: Row): CiSecret {
  return { name: row.name, updatedBy: row.updatedBy, createdAt: row.createdAt.toISOString(), updatedAt: row.updatedAt.toISOString() };
}
