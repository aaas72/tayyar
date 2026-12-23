import { ConflictException, Inject, Injectable, NotFoundException } from '@nestjs/common';
import { suggestedLabels, type CreateLabel, type Label, type LabelList, type UpdateLabel } from '@tayyar/shared';
import { APP_CONFIG } from '../../core/config/config.module.js';
import type { AppConfig } from '../../core/config/env.js';
import type { ClientContext } from '../../core/http/client-context.js';
import { localeOr } from '../../core/i18n/server-text.js';
import { PrismaService, type Db } from '../../core/prisma/prisma.service.js';
import { Prisma, type Label as LabelRow } from '../../generated/prisma/client.js';
import { AuditService, type AuditAction } from '../audit/audit.service.js';
import { auditActorOf, type AuthContext } from '../auth/auth.decorators.js';
import { assertGranted } from '../rbac/permission.guard.js';
import { has, lockRepository, sameName, type Grant } from './issue-support.js';

const isUniqueViolation = (error: unknown) =>
  error instanceof Prisma.PrismaClientKnownRequestError && (error.code === 'P2002' || String(error.message).includes('labels_repository_id_lower_name_key'));

/**
 * Repository labels (ADR-058 §4): anyone who reads lists them; defining,
 * renaming, recolouring and deleting needs repository.settings and is
 * audited. Deleting removes the label from issues (their timeline keeps
 * the name as text).
 */
@Injectable()
export class LabelsService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly audit: AuditService,
    @Inject(APP_CONFIG) private readonly config: AppConfig,
  ) {}

  async list(grant: Grant): Promise<LabelList> {
    const rows = await this.prisma.label.findMany({
      where: { repositoryId: grant.resource.repository.id },
      include: { _count: { select: { issues: { where: { issue: { state: 'OPEN' } } } } } },
    });
    return {
      items: rows.map((r) => this.toDto(r, r._count.issues)).sort((a, b) => a.name.localeCompare(b.name, 'tr')),
      canManage: has(grant, 'repository.settings'),
    };
  }

  async create(grant: Grant, auth: AuthContext, input: Required<CreateLabel>, client: ClientContext): Promise<Label> {
    assertGranted(grant, 'repository.settings');
    const label = await this.write(async (tx) => {
      await lockRepository(tx, grant.resource.repository.id);
      await this.assertFree(tx, grant, input.name, null);
      const created = await tx.label.create({ data: { repositoryId: grant.resource.repository.id, ...input } });
      await this.record(tx, grant, auth, 'label.created', created, client, { name: created.name, color: created.color });
      return created;
    });
    return this.toDto(label, 0);
  }

  /** Adds the suggested labels the repository does not have yet (by name, ignoring case), in the person's language (ADR-084). */
  async addSuggested(grant: Grant, auth: AuthContext, client: ClientContext): Promise<LabelList> {
    assertGranted(grant, 'repository.settings');
    await this.write(async (tx) => {
      await lockRepository(tx, grant.resource.repository.id);
      const existing = await tx.label.findMany({ where: { repositoryId: grant.resource.repository.id }, select: { name: true } });
      for (const s of suggestedLabels(localeOr(auth.user.locale, this.config.TAYYAR_DEFAULT_LOCALE))) {
        if (existing.some((e) => sameName(e.name, s.name))) continue;
        const created = await tx.label.create({ data: { repositoryId: grant.resource.repository.id, name: s.name, color: s.color, description: s.description } });
        await this.record(tx, grant, auth, 'label.created', created, client, { name: created.name, color: created.color, suggested: true });
      }
    });
    return this.list(grant);
  }

  async update(grant: Grant, auth: AuthContext, id: string, change: UpdateLabel, client: ClientContext): Promise<Label> {
    assertGranted(grant, 'repository.settings');
    const label = await this.write(async (tx) => {
      await lockRepository(tx, grant.resource.repository.id);
      const current = await this.find(tx, grant, id);
      if (change.name !== undefined) await this.assertFree(tx, grant, change.name, id);
      const data = {
        ...(change.name !== undefined && change.name !== current.name ? { name: change.name } : {}),
        ...(change.color !== undefined && change.color !== current.color ? { color: change.color } : {}),
        ...(change.description !== undefined && change.description !== current.description ? { description: change.description } : {}),
      };
      if (Object.keys(data).length === 0) return current;
      const updated = await tx.label.update({ where: { id }, data });
      await this.record(tx, grant, auth, 'label.updated', updated, client, {
        name: updated.name,
        fields: Object.keys(data),
        ...(data.name ? { from: current.name } : {}),
      });
      return updated;
    });
    const open = await this.prisma.issueLabel.count({ where: { labelId: id, issue: { state: 'OPEN' } } });
    return this.toDto(label, open);
  }

  async delete(grant: Grant, auth: AuthContext, id: string, client: ClientContext): Promise<void> {
    assertGranted(grant, 'repository.settings');
    await this.prisma.$transaction(async (tx) => {
      await lockRepository(tx, grant.resource.repository.id);
      const label = await this.find(tx, grant, id);
      const issues = await tx.issueLabel.count({ where: { labelId: id } });
      await tx.label.delete({ where: { id } });
      await this.record(tx, grant, auth, 'label.deleted', label, client, { name: label.name, issues });
    });
  }

  private async write<T>(run: (tx: Db) => Promise<T>): Promise<T> {
    try {
      return await this.prisma.$transaction(run);
    } catch (error) {
      if (isUniqueViolation(error)) throw new ConflictException('label_exists');
      throw error;
    }
  }

  private async assertFree(tx: Db, grant: Grant, name: string, except: string | null): Promise<void> {
    const labels = await tx.label.findMany({ where: { repositoryId: grant.resource.repository.id }, select: { id: true, name: true } });
    if (labels.some((l) => l.id !== except && sameName(l.name, name))) throw new ConflictException('label_exists');
  }

  private async find(tx: Db, grant: Grant, id: string): Promise<LabelRow> {
    const label = await tx.label.findFirst({ where: { id, repositoryId: grant.resource.repository.id } });
    if (!label) throw new NotFoundException('label_not_found');
    return label;
  }

  private toDto(l: LabelRow, openIssues: number): Label {
    return { id: l.id, name: l.name, color: l.color, description: l.description, openIssues };
  }

  private record(tx: Db, grant: Grant, auth: AuthContext, action: AuditAction, label: LabelRow, client: ClientContext, metadata: Record<string, Prisma.InputJsonValue>): Promise<void> {
    const { resource } = grant;
    return this.audit.record(tx, {
      action,
      actor: auditActorOf(auth),
      target: { type: 'label', id: label.id },
      namespaceId: resource.namespaceId,
      repositoryId: resource.repository.id,
      client,
      metadata: { repository: resource.label, ...metadata },
    });
  }
}
