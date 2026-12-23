import { CodeSearchTrigger } from '../code-search/code-search.trigger.js';
import { DependencyScanTrigger } from '../security-alerts/dependency-scan.trigger.js';
import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
  Inject,
  Injectable,
  Logger,
  NotFoundException,
  PayloadTooLargeException,
} from '@nestjs/common';
import type { CreateRepositoryRequest, DeletedRepository, Repository as RepositoryDto, TemplateScope, UpdateRepositoryRequest } from '@tayyar/shared';
import { CLOCK, type Clock } from '../../core/clock/clock.js';
import { APP_CONFIG } from '../../core/config/config.module.js';
import type { AppConfig } from '../../core/config/env.js';
import type { ClientContext } from '../../core/http/client-context.js';
import { PrismaService, type Db } from '../../core/prisma/prisma.service.js';
import { localeOr } from '../../core/i18n/server-text.js';
import { Prisma } from '../../generated/prisma/client.js';
import { AuditService, type AuditAction } from '../audit/audit.service.js';
import { auditActorOf, type AuthContext } from '../auth/auth.decorators.js';
import { GitInputValidator } from '../git/git-input-validator.js';
import { GitReader } from '../git/git-reader.js';
import { GitWriter } from '../git/git-writer.js';
import { RepositoryStorageMissingError } from '../git/git.errors.js';
import { RepoStorage } from '../git/repo-storage.js';
import { WriteGate } from '../git/write-gate.js';
import { AccessService, actorOf } from '../rbac/access.service.js';
import { decide } from '../rbac/access-policy.js';
import { assertGranted, type ResourceGrant } from '../rbac/permission.guard.js';
import { NamespaceResolver, type ResolvedNamespace } from './namespace.resolver.js';
import { gitignoreTemplate } from './gitignore-templates.js';
import { livePagesUrl, openIssueCount, openSecurityAlertCount, toRepositoryDto } from './repositories.service.js';
import { RepositoryResolver, type ResolvedRepository } from './repository.resolver.js';
import { usableTemplates } from './visibility.js';

const DAY = 86_400_000;
/** Soft-deleted repositories stay restorable this long (ADR-039 §2, DATABASE_DESIGN §7). */
export const TRASH_RETENTION_DAYS = 30;
/** create() runs git inside the transaction; give it room under load. */
const CREATE_TX = { maxWait: 10_000, timeout: 60_000 } as const;

type CreateInput = Required<Pick<CreateRepositoryRequest, 'slug' | 'defaultBranch' | 'initReadme'>> &
  Pick<CreateRepositoryRequest, 'gitignore' | 'template'> & { description?: string };

/** ADR-065 §4: a template's tree may hold at most this much (git's on-disk size). */
export const TEMPLATE_MAX_BYTES = 200 * 1024 * 1024;

interface TemplateSource {
  id: string;
  fullName: string;
  defaultBranch: string;
}

const isUniqueViolation = (error: unknown) => error instanceof Prisma.PrismaClientKnownRequestError && error.code === 'P2002';

/**
 * Repository lifecycle (ADR-039): create (with the bare repository on disk),
 * settings, archive, transfer, soft delete into trash/, ADMIN restore and
 * the permanent purge. Database row, audit record and disk change succeed
 * or fail together: the disk step runs last inside the transaction and is
 * undone if the commit fails.
 */
@Injectable()
export class RepositoryLifecycleService {
  private readonly logger = new Logger(RepositoryLifecycleService.name);

  constructor(
    private readonly prisma: PrismaService,
    private readonly audit: AuditService,
    private readonly storage: RepoStorage,
    private readonly writer: GitWriter,
    private readonly validator: GitInputValidator,
    private readonly access: AccessService,
    private readonly repositories: RepositoryResolver,
    private readonly namespaces: NamespaceResolver,
    private readonly reader: GitReader,
    private readonly gate: WriteGate,
    private readonly codeSearch: CodeSearchTrigger,
    private readonly dependencyScan: DependencyScanTrigger,
    @Inject(APP_CONFIG) private readonly config: AppConfig,
    @Inject(CLOCK) private readonly clock: Clock,
  ) {}

  async create(grant: ResourceGrant<ResolvedNamespace>, auth: AuthContext, input: CreateInput, client: ClientContext): Promise<RepositoryDto> {
    assertGranted(grant, 'repository.create');
    if (!(await this.validator.isBranchName(input.defaultBranch))) throw new BadRequestException('invalid_branch_name');
    const { resource } = grant;
    const description = input.description ?? '';
    // The schema refuses these together; the service does not rely on it.
    if (input.template && (input.initReadme || input.gitignore)) throw new BadRequestException('template_with_files');
    const template = input.template ? await this.usableTemplate(auth, input.template) : null;
    const files = [
      ...(input.initReadme ? [{ name: 'README.md', content: `# ${input.slug}\n${description ? `\n${description}\n` : ''}` }] : []),
      ...(input.gitignore ? [{ name: '.gitignore', content: gitignoreTemplate(input.gitignore, localeOr(auth.user.locale, this.config.TAYYAR_DEFAULT_LOCALE)) }] : []),
    ];
    const author = { name: auth.user.displayName, email: auth.user.email };
    let created: string | null = null;
    try {
      await this.prisma.$transaction(async (tx) => {
        await this.holdNamespace(tx, resource.namespaceId);
        const repo = await tx.repository.create({
          data: {
            namespaceId: resource.namespaceId,
            slug: input.slug,
            activeSlug: input.slug,
            description,
            createdById: auth.user.id,
            defaultBranch: input.defaultBranch,
            isEmpty: !template && files.length === 0,
          },
        });
        await this.record(tx, auth, 'repository.created', repo.id, resource.namespaceId, client, {
          repository: `${resource.path}/${input.slug}`,
          defaultBranch: input.defaultBranch,
          initReadme: input.initReadme,
          ...(input.gitignore ? { gitignore: input.gitignore } : {}),
          ...(template ? { template: template.fullName } : {}),
        });
        const now = this.clock.now();
        const seed = template
          ? (gitDir: string) => this.seedFromTemplate(gitDir, template, input.defaultBranch, author, now)
          : files.length > 0
            ? (gitDir: string) => this.writer.initialCommit(gitDir, { branch: input.defaultBranch, files, message: 'Initial commit', author, date: now })
            : undefined;
        await this.storage.create(repo.id, input.defaultBranch, seed);
        if (seed) await this.codeSearch.enqueue(tx, repo.id);
        if (seed) await this.dependencyScan.enqueue(tx, repo.id);
        created = repo.id;
      }, CREATE_TX);
    } catch (error) {
      // The directory exists but the row did not commit: remove it.
      if (created) await this.storage.discard(created).catch(() => this.logger.error(`could not remove ${created}`));
      if (isUniqueViolation(error)) throw new ConflictException('slug_taken');
      throw error;
    }
    return this.view(auth, resource.path, input.slug);
  }

  /**
   * ADR-065 §3: a template the caller may use, by its full name. Not found
   * and not allowed look the same, so a private template's name does not leak.
   */
  private async usableTemplate(auth: AuthContext, fullName: string): Promise<TemplateSource> {
    const [path = '', slug = ''] = fullName.split('/');
    const row = await this.prisma.repository.findFirst({
      where: { AND: [usableTemplates(auth), { activeSlug: slug, namespace: { path } }] },
      select: { id: true, defaultBranch: true, isEmpty: true },
    });
    if (!row) throw new NotFoundException('template_not_found');
    if (row.isEmpty) throw new ConflictException('template_empty');
    return { id: row.id, fullName: `${path}/${slug}`, defaultBranch: row.defaultBranch };
  }

  /** The template branch's current tree as the first commit (ADR-065 §2, §4). */
  private async seedFromTemplate(gitDir: string, template: TemplateSource, branch: string, author: { name: string; email: string }, date: Date): Promise<void> {
    const result = await this.writer.commitFromTemplate(gitDir, this.storage.pathFor(template.id), {
      templateBranch: template.defaultBranch,
      branch,
      message: 'Initial commit',
      author,
      date,
      maxBytes: TEMPLATE_MAX_BYTES,
    });
    if (!result.ok) {
      if (result.reason === 'too_large') throw new PayloadTooLargeException('template_too_large');
      throw new ConflictException('template_empty');
    }
  }

  /**
   * Description and/or default branch. A new default branch must exist; it
   * moves HEAD on disk too, so it is refused on an archived repository and
   * during a write freeze (ADR-040 §11).
   */
  async update(grant: ResourceGrant<ResolvedRepository>, auth: AuthContext, input: UpdateRepositoryRequest, client: ClientContext): Promise<RepositoryDto> {
    assertGranted(grant, 'repository.settings');
    const { resource } = grant;
    const gitDir = this.storage.pathFor(resource.repository.id);
    const switching = input.defaultBranch !== undefined && input.defaultBranch !== resource.repository.defaultBranch;
    if (switching) await this.gate.assertWritable();
    await this.prisma.$transaction(async (tx) => {
      const row = await this.lock(tx, resource.repository.id);
      const data: Prisma.RepositoryUpdateInput = {};
      const fields: string[] = [];
      const extra: Record<string, string> = {};
      if (input.description !== undefined) {
        data.description = input.description;
        fields.push('description');
      }
      if (switching && input.defaultBranch !== undefined) {
        if (row.is_archived) throw new ForbiddenException('repository_archived');
        if ((await this.reader.branchOid(gitDir, input.defaultBranch)) === null) throw new BadRequestException('branch_not_found');
        await this.writer.setHead(gitDir, input.defaultBranch);
        data.defaultBranch = input.defaultBranch;
        fields.push('defaultBranch');
        extra.previousDefaultBranch = resource.repository.defaultBranch;
        extra.defaultBranch = input.defaultBranch;
        await this.codeSearch.enqueue(tx, resource.repository.id);
        await this.dependencyScan.enqueue(tx, resource.repository.id);
      }
      // ADR-064 §4: its own audit action, so turning the scan off stands out in the log.
      const scanChange = input.secretScanEnabled !== undefined && input.secretScanEnabled !== resource.repository.secretScanEnabled ? input.secretScanEnabled : undefined;
      if (scanChange !== undefined) {
        // archived = read-only (ADR-039 §4): no turning push protection off on the way out either
        if (row.is_archived) throw new ForbiddenException('repository_archived');
        await tx.repository.update({ where: { id: resource.repository.id }, data: { secretScanEnabled: scanChange } });
        await this.record(tx, auth, 'repository.secret_scan_changed', resource.repository.id, resource.namespaceId, client, {
          repository: resource.label,
          enabled: scanChange,
        });
      }
      // ADR-065 §1: only a system ADMIN makes a template company-wide; narrowing is open to the repository admin.
      const scope = input.templateScope;
      if (scope !== undefined && scope !== resource.repository.templateScope) {
        if (row.is_archived) throw new ForbiddenException('repository_archived');
        if (scope === 'EVERYONE' && auth.user.systemRole !== 'ADMIN') throw new ForbiddenException('template_everyone_admin_only');
        await this.changeTemplateScope(tx, auth, resource, resource.repository.templateScope, scope, client, null);
      }
      if (fields.length === 0) return;
      await tx.repository.update({ where: { id: resource.repository.id }, data });
      await this.record(tx, auth, 'repository.updated', resource.repository.id, resource.namespaceId, client, {
        repository: resource.label,
        fields,
        ...extra,
      });
    });
    return this.view(auth, resource.namespacePath, resource.repository.slug);
  }

  /** ADR-065 §1: an ADMIN from administration, member or not; a reason is required and recorded. */
  async adminSetTemplateScope(
    auth: AuthContext,
    resource: ResolvedRepository,
    scope: TemplateScope | null,
    reason: string,
    client: ClientContext,
  ): Promise<RepositoryDto> {
    await this.prisma.$transaction(async (tx) => {
      await this.lock(tx, resource.repository.id);
      const { templateScope: previous } = await tx.repository.findUniqueOrThrow({ where: { id: resource.repository.id }, select: { templateScope: true } });
      if (scope === previous) return;
      await this.changeTemplateScope(tx, auth, resource, previous, scope, client, reason);
    });
    return this.view(auth, resource.namespacePath, resource.repository.slug);
  }

  private async changeTemplateScope(
    tx: Db,
    auth: AuthContext,
    resource: ResolvedRepository,
    previous: TemplateScope | null,
    scope: TemplateScope | null,
    client: ClientContext,
    reason: string | null,
  ): Promise<void> {
    await tx.repository.update({ where: { id: resource.repository.id }, data: { templateScope: scope } });
    await this.audit.record(tx, {
      action: 'repository.template_changed',
      actor: auditActorOf(auth),
      target: { type: 'repository', id: resource.repository.id },
      namespaceId: resource.namespaceId,
      repositoryId: resource.repository.id,
      adminOverride: reason !== null,
      client,
      metadata: {
        repository: resource.label,
        scope: scope ?? 'NONE',
        previousScope: previous ?? 'NONE',
        ...(reason !== null ? { reason } : {}),
      },
    });
  }

  async setArchived(grant: ResourceGrant<ResolvedRepository>, auth: AuthContext, archived: boolean, client: ClientContext): Promise<RepositoryDto> {
    assertGranted(grant, 'repository.archive');
    const { resource } = grant;
    await this.prisma.$transaction(async (tx) => {
      const row = await this.lock(tx, resource.repository.id);
      if (row.is_archived === archived) throw new ConflictException(archived ? 'already_archived' : 'not_archived');
      await tx.repository.update({ where: { id: resource.repository.id }, data: { isArchived: archived } });
      await this.record(
        tx,
        auth,
        archived ? 'repository.archived' : 'repository.unarchived',
        resource.repository.id,
        resource.namespaceId,
        client,
        { repository: resource.label },
        grant,
      );
    });
    return this.view(auth, resource.namespacePath, resource.repository.slug);
  }

  /**
   * ADR-039 §3: an OWNER moves the repository to a namespace where they may
   * create repositories; an ADMIN override (with reason) may target any
   * active namespace. Only the row moves; the disk path is the id (ADR-014).
   */
  async transfer(grant: ResourceGrant<ResolvedRepository>, auth: AuthContext, targetPath: string, client: ClientContext): Promise<RepositoryDto> {
    assertGranted(grant, 'repository.transfer');
    const { resource } = grant;
    const target = await this.namespaces.byPath(targetPath);
    if (!target) throw new NotFoundException('target_not_found');
    if (target.namespaceId === resource.namespaceId) throw new BadRequestException('same_namespace');
    const atTarget = await this.access.resolve(actorOf(auth), target.ctx);
    if (!grant.override) {
      const decision = decide(atTarget, 'repository.create');
      if (decision === 'hidden') throw new NotFoundException('target_not_found');
      if (decision !== 'allow') throw new ForbiddenException('target_not_allowed');
    } else if (atTarget.role !== null && atTarget.role !== 'REPORTER') {
      // ADR-038 §5 (B4): an override never makes the ADMIN able to write to the
      // repository, so not into their own namespace or a project they write to.
      throw new ForbiddenException('override_self_target');
    }
    const newOwner = target.ctx.namespaceKind === 'USER' ? target.ctx.ownerUserId : null;
    try {
      await this.prisma.$transaction(async (tx) => {
        await this.lock(tx, resource.repository.id);
        await this.holdNamespace(tx, target.namespaceId, 'target_not_found');
        if (newOwner) {
          const owner = await tx.user.findUnique({ where: { id: newOwner }, select: { status: true } });
          if (owner?.status !== 'ACTIVE') throw new ConflictException('user_not_active');
        }
        await tx.repository.update({ where: { id: resource.repository.id }, data: { namespaceId: target.namespaceId } });
        // The new personal owner is OWNER through the namespace; a collaborator row would be redundant.
        if (newOwner) await tx.repositoryMember.deleteMany({ where: { repositoryId: resource.repository.id, userId: newOwner } });
        await this.record(
          tx,
          auth,
          'repository.transferred',
          resource.repository.id,
          target.namespaceId,
          client,
          { repository: `${target.path}/${resource.repository.slug}`, from: resource.label, to: `${target.path}/${resource.repository.slug}` },
          grant,
        );
      });
    } catch (error) {
      if (isUniqueViolation(error)) throw new ConflictException('slug_taken');
      throw error;
    }
    return this.view(auth, target.path, resource.repository.slug);
  }

  /** Soft delete (ADR-039 §2): hidden at once, slug free again, directory moved to trash/. */
  async remove(grant: ResourceGrant<ResolvedRepository>, auth: AuthContext, client: ClientContext): Promise<void> {
    assertGranted(grant, 'repository.delete');
    const { resource } = grant;
    const id = resource.repository.id;
    let moved = false;
    try {
      await this.prisma.$transaction(async (tx) => {
        await this.lock(tx, id);
        await tx.repository.update({ where: { id }, data: { deletedAt: this.clock.now(), activeSlug: null } });
        await this.record(tx, auth, 'repository.deleted', id, resource.namespaceId, client, { repository: resource.label }, grant);
        try {
          await this.storage.moveToTrash(id);
          moved = true;
        } catch (error) {
          // A repository missing on disk can still be deleted; nothing to move.
          if (!(error instanceof RepositoryStorageMissingError)) throw error;
          this.logger.warn(`repository ${id} was missing on disk while being deleted`);
        }
      });
    } catch (error) {
      if (moved) await this.storage.restoreFromTrash(id).catch(() => this.logger.error(`could not move ${id} back from trash`));
      throw error;
    }
  }

  async listDeleted(): Promise<DeletedRepository[]> {
    const rows = await this.prisma.repository.findMany({
      where: { deletedAt: { not: null } },
      include: { namespace: { select: { path: true } } },
      orderBy: { deletedAt: 'desc' },
      take: 500,
    });
    return rows.map((r) => ({
      id: r.id,
      fullName: `${r.namespace.path}/${r.slug}`,
      description: r.description,
      deletedAt: r.deletedAt!.toISOString(),
      purgeAfter: new Date(r.deletedAt!.getTime() + TRASH_RETENTION_DAYS * DAY).toISOString(),
    }));
  }

  /** ADMIN only (controller), always with a reason; audited as an override. */
  async restore(auth: AuthContext, id: string, reason: string, client: ClientContext): Promise<RepositoryDto> {
    let restored: { path: string; slug: string } | null = null;
    let moved = false;
    try {
      await this.prisma.$transaction(async (tx) => {
        const [row] = await tx.$queryRaw<{ id: string }[]>`
          SELECT id FROM repositories WHERE id = ${id}::uuid AND deleted_at IS NOT NULL FOR UPDATE`;
        if (!row) throw new NotFoundException('not_found');
        const repo = await tx.repository.findUniqueOrThrow({
          where: { id },
          include: { namespace: { select: { path: true } } },
        });
        await this.holdNamespace(tx, repo.namespaceId, null);
        await tx.repository.update({ where: { id }, data: { deletedAt: null, activeSlug: repo.slug } });
        const label = `${repo.namespace.path}/${repo.slug}`;
        await this.audit.record(tx, {
          action: 'repository.restored',
          actor: auditActorOf(auth),
          target: { type: 'repository', id },
          namespaceId: repo.namespaceId,
          repositoryId: id,
          adminOverride: true,
          client,
          metadata: { repository: label, reason },
        });
        await this.storage.restoreFromTrash(id);
        moved = true;
        restored = { path: repo.namespace.path, slug: repo.slug };
      });
    } catch (error) {
      if (moved) await this.storage.moveToTrash(id).catch(() => this.logger.error(`could not move ${id} back to trash`));
      if (isUniqueViolation(error)) throw new ConflictException('slug_taken');
      throw error;
    }
    const { path, slug } = restored as unknown as { path: string; slug: string };
    return this.view(auth, path, slug);
  }

  /** The caller's view of a repository after a change (fresh row and access). */
  private async view(auth: AuthContext, namespacePath: string, slug: string): Promise<RepositoryDto> {
    const resolved = await this.repositories.byPath(namespacePath, slug);
    if (!resolved) throw new NotFoundException('not_found');
    const id = resolved.repository.id;
    return toRepositoryDto(resolved, await this.access.resolve(actorOf(auth), resolved.ctx), this.config, await openIssueCount(this.prisma, id), await livePagesUrl(this.prisma, this.config, id), await openSecurityAlertCount(this.prisma, id));
  }

  /**
   * A project namespace's row is held (FOR SHARE) while a repository enters
   * it, so a concurrent project delete (FOR UPDATE, then counting active
   * repositories) either sees the new repository or wins and makes this fail.
   * notFound null → 409 namespace_deleted (restore), otherwise a 404 code.
   */
  private async holdNamespace(tx: Db, namespaceId: string, notFound: string | null = 'not_found'): Promise<void> {
    // Personal namespaces have no project row: nothing to hold.
    const [project] = await tx.$queryRaw<{ deleted: boolean }[]>`
      SELECT deleted_at IS NOT NULL AS deleted FROM projects
      WHERE id = (SELECT project_id FROM namespaces WHERE id = ${namespaceId}::uuid)
      FOR SHARE`;
    if (!project?.deleted) return;
    if (notFound === null) throw new ConflictException('namespace_deleted');
    throw new NotFoundException(notFound);
  }

  /** Row lock against concurrent lifecycle changes; a repository deleted meanwhile is not found. */
  private async lock(tx: Db, id: string): Promise<{ is_archived: boolean }> {
    const [row] = await tx.$queryRaw<{ is_archived: boolean }[]>`
      SELECT is_archived FROM repositories WHERE id = ${id}::uuid AND deleted_at IS NULL FOR UPDATE`;
    if (!row) throw new NotFoundException('not_found');
    return row;
  }

  private record(
    tx: Db,
    auth: AuthContext,
    action: AuditAction,
    repositoryId: string,
    namespaceId: string,
    client: ClientContext,
    metadata: Record<string, Prisma.InputJsonValue>,
    grant?: ResourceGrant,
  ): Promise<void> {
    const override = grant?.override ?? null;
    return this.audit.record(tx, {
      action,
      actor: auditActorOf(auth),
      target: { type: 'repository', id: repositoryId },
      namespaceId,
      repositoryId,
      adminOverride: override !== null,
      client,
      metadata: { ...metadata, ...(override ? { reason: override.reason } : {}) },
    });
  }
}
