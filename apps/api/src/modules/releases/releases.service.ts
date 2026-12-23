import { ConflictException, Inject, Injectable, NotFoundException, UnprocessableEntityException } from '@nestjs/common';
import {
  isSemverTag,
  parseSemverTag,
  RELEASE_PAGE_SIZE,
  sortSemverTagsDesc,
  type CreateReleaseRequestSchema,
  type Release,
  type ReleaseList,
  type UpdateReleaseRequestSchema,
} from '@tayyar/shared';
import type { z } from 'zod';
import { CLOCK, type Clock } from '../../core/clock/clock.js';
import type { ClientContext } from '../../core/http/client-context.js';
import { PrismaService, type Db } from '../../core/prisma/prisma.service.js';
import type { Release as ReleaseRow } from '../../generated/prisma/client.js';
import { AuditService } from '../audit/audit.service.js';
import { auditActorOf, type AuthContext } from '../auth/auth.decorators.js';
import { GitReader } from '../git/git-reader.js';
import { GitWriter } from '../git/git-writer.js';
import { RepositoryStorageMissingError } from '../git/git.errors.js';
import { RepoStorage } from '../git/repo-storage.js';
import { WriteGate } from '../git/write-gate.js';
import { decide } from '../rbac/access-policy.js';
import { assertGranted, type ResourceGrant } from '../rbac/permission.guard.js';
import type { ResolvedRepository } from '../repositories/repository.resolver.js';
import { lockRepository } from './release-tags.js';

type Grant = ResourceGrant<ResolvedRepository>;
type CreateBody = z.infer<typeof CreateReleaseRequestSchema>;
type UpdateBody = z.infer<typeof UpdateReleaseRequestSchema>;
type Row = ReleaseRow & { author: { username: string; displayName: string } };

const withAuthor = { author: { select: { username: true, displayName: true } } } as const;

/** A version with a pre-release part is always a pre-release (ADR-044 §4). */
const forcedPrerelease = (tag: string) => (parseSemverTag(tag)?.prerelease.length ?? 0) > 0;

/**
 * Releases (ADR-044 §4-6): drafts for release.manage holders only; a
 * published release has a tag (created on publishing if missing, or the one
 * that appeared meanwhile). Writes run under the repository row lock, the
 * same lock tag and branch writes take.
 */
@Injectable()
export class ReleasesService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly reader: GitReader,
    private readonly writer: GitWriter,
    private readonly storage: RepoStorage,
    private readonly gate: WriteGate,
    private readonly audit: AuditService,
    @Inject(CLOCK) private readonly clock: Clock,
  ) {}

  async list(grant: Grant, page: number): Promise<ReleaseList> {
    const repositoryId = grant.resource.repository.id;
    const canManage = this.canManage(grant);
    const where = { repositoryId, ...(canManage ? {} : { isDraft: false }) };
    const [total, rows] = await Promise.all([
      this.prisma.release.count({ where }),
      this.prisma.release.findMany({
        where,
        include: withAuthor,
        // drafts (no publication time) first, then newest published
        orderBy: [{ publishedAt: { sort: 'desc', nulls: 'first' } }, { createdAt: 'desc' }],
        skip: (page - 1) * RELEASE_PAGE_SIZE,
        take: RELEASE_PAGE_SIZE,
      }),
    ]);
    const context = await this.context(grant);
    const latestRow = context.latest
      ? (rows.find((r) => r.tagName === context.latest) ??
        (await this.prisma.release.findUnique({ where: { repositoryId_tagName: { repositoryId, tagName: context.latest } }, include: withAuthor })))
      : null;
    return {
      items: rows.map((r) => this.view(r, context)),
      page,
      pageSize: RELEASE_PAGE_SIZE,
      total,
      canManage,
      latest: latestRow ? this.view(latestRow, context) : null,
    };
  }

  async get(grant: Grant, tag: string): Promise<Release> {
    const row = await this.find(this.prisma, grant, tag);
    return this.view(row, await this.context(grant));
  }

  async create(grant: Grant, auth: AuthContext, body: CreateBody, client: ClientContext): Promise<Release> {
    assertGranted(grant, 'release.manage');
    const gitDir = await this.gitDir(grant);
    const repositoryId = grant.resource.repository.id;
    const tagCommit = await this.reader.tagCommit(gitDir, body.tagName);
    let targetSha: string;
    if (tagCommit) {
      if (body.target !== undefined && (await this.commitOf(gitDir, body.target)) !== tagCommit) throw new UnprocessableEntityException('target_mismatch');
      targetSha = tagCommit;
    } else {
      if (body.target === undefined) throw new UnprocessableEntityException('target_required');
      targetSha = await this.commitOf(gitDir, body.target);
    }
    if (!body.draft && !tagCommit) await this.gate.assertWritable();
    const prerelease = body.prerelease || forcedPrerelease(body.tagName);

    const row = await this.prisma.$transaction(async (tx) => {
      await lockRepository(tx, repositoryId);
      if (await tx.release.findUnique({ where: { repositoryId_tagName: { repositoryId, tagName: body.tagName } }, select: { id: true } })) {
        throw new ConflictException('release_exists');
      }
      if (!body.draft) targetSha = await this.ensureTag(gitDir, auth, body.tagName, targetSha, body.title);
      const created = await tx.release.create({
        data: {
          repositoryId,
          tagName: body.tagName,
          targetSha,
          title: body.title,
          notes: body.notes,
          isPrerelease: prerelease,
          isDraft: body.draft,
          authorId: auth.user.id,
          publishedAt: body.draft ? null : this.clock.now(),
        },
        include: withAuthor,
      });
      await this.record(tx, grant, auth, 'release.created', created, client, { draft: body.draft, prerelease });
      if (!body.draft) await this.record(tx, grant, auth, 'release.published', created, client, { commit: targetSha });
      return created;
    });
    return this.view(row, await this.context(grant));
  }

  async update(grant: Grant, auth: AuthContext, tag: string, body: UpdateBody, client: ClientContext): Promise<Release> {
    assertGranted(grant, 'release.manage');
    const gitDir = await this.gitDir(grant);
    const repositoryId = grant.resource.repository.id;
    const row = await this.prisma.$transaction(async (tx) => {
      await lockRepository(tx, repositoryId);
      const current = await this.find(tx, grant, tag);
      const published = !current.isDraft;
      if (published && (body.tagName !== undefined || body.target !== undefined)) throw new UnprocessableEntityException('release_published');

      const data: Partial<Pick<ReleaseRow, 'tagName' | 'targetSha' | 'title' | 'notes' | 'isPrerelease'>> = {};
      const tagName = body.tagName ?? current.tagName;
      if (body.tagName !== undefined && body.tagName !== current.tagName) {
        if (await tx.release.findUnique({ where: { repositoryId_tagName: { repositoryId, tagName } }, select: { id: true } })) throw new ConflictException('release_exists');
        data.tagName = tagName;
      }
      if (!published && (body.tagName !== undefined || body.target !== undefined)) {
        const tagCommit = await this.reader.tagCommit(gitDir, tagName);
        const wanted = body.target !== undefined ? await this.commitOf(gitDir, body.target) : null;
        if (tagCommit && wanted && wanted !== tagCommit) throw new UnprocessableEntityException('target_mismatch');
        const targetSha = tagCommit ?? wanted ?? current.targetSha;
        if (targetSha !== current.targetSha) data.targetSha = targetSha;
      }
      if (body.title !== undefined && body.title !== current.title) data.title = body.title;
      if (body.notes !== undefined && body.notes !== current.notes) data.notes = body.notes;
      const prerelease = (body.prerelease ?? current.isPrerelease) || forcedPrerelease(tagName);
      if (prerelease !== current.isPrerelease) data.isPrerelease = prerelease;

      const fields = Object.keys(data);
      if (fields.length === 0) return current;
      const updated = await tx.release.update({ where: { id: current.id }, data, include: withAuthor });
      // field names only: titles and notes stay out of the audit log (ADR-044 §9)
      await this.record(tx, grant, auth, 'release.updated', updated, client, { fields, ...(data.tagName ? { previousTag: current.tagName } : {}) });
      return updated;
    });
    return this.view(row, await this.context(grant));
  }

  async publish(grant: Grant, auth: AuthContext, tag: string, client: ClientContext): Promise<Release> {
    assertGranted(grant, 'release.manage');
    const gitDir = await this.gitDir(grant);
    const repositoryId = grant.resource.repository.id;
    if (!(await this.reader.tagCommit(gitDir, tag))) await this.gate.assertWritable();
    const row = await this.prisma.$transaction(async (tx) => {
      await lockRepository(tx, repositoryId);
      const current = await this.find(tx, grant, tag);
      if (!current.isDraft) throw new ConflictException('already_published');
      const targetSha = await this.ensureTag(gitDir, auth, current.tagName, current.targetSha, current.title);
      const updated = await tx.release.update({
        where: { id: current.id },
        data: { isDraft: false, publishedAt: this.clock.now(), targetSha },
        include: withAuthor,
      });
      await this.record(tx, grant, auth, 'release.published', updated, client, { commit: targetSha });
      return updated;
    });
    return this.view(row, await this.context(grant));
  }

  /** Removes the release; its tag stays (ADR-044 §5). */
  async remove(grant: Grant, auth: AuthContext, tag: string, client: ClientContext): Promise<void> {
    assertGranted(grant, 'release.manage');
    await this.prisma.$transaction(async (tx) => {
      await lockRepository(tx, grant.resource.repository.id);
      const current = await this.find(tx, grant, tag);
      await tx.release.delete({ where: { id: current.id } });
      await this.record(tx, grant, auth, 'release.deleted', current, client, { draft: current.isDraft });
    });
  }

  /**
   * The tag a published release needs: the existing one wins (its commit
   * becomes the target), otherwise an annotated tag on `targetSha` with the
   * title as message. Runs under the repository lock.
   */
  private async ensureTag(gitDir: string, auth: AuthContext, tagName: string, targetSha: string, title: string): Promise<string> {
    const existing = await this.reader.tagCommit(gitDir, tagName);
    if (existing) return existing;
    if ((await this.reader.resolve(gitDir, targetSha)) === null) throw new UnprocessableEntityException('target_missing');
    const created = await this.writer.createTag(gitDir, {
      name: tagName,
      commit: targetSha,
      message: title,
      tagger: { name: auth.user.displayName, email: auth.user.email },
      date: this.clock.now(),
    });
    // a non-tag ref in the way (a tag "v1.0.0/x" cannot exist next to "v1.0.0")
    if (!created) throw new ConflictException('ref_conflict');
    return targetSha;
  }

  /** Release by tag; drafts exist only for release.manage holders. */
  private async find(db: Db, grant: Grant, tag: string): Promise<Row> {
    if (!isSemverTag(tag)) throw new NotFoundException('release_not_found');
    const row = await db.release.findUnique({
      where: { repositoryId_tagName: { repositoryId: grant.resource.repository.id, tagName: tag } },
      include: withAuthor,
    });
    if (!row || (row.isDraft && !this.canManage(grant))) throw new NotFoundException('release_not_found');
    return row;
  }

  private async commitOf(gitDir: string, ref: string): Promise<string> {
    const resolved = await this.reader.resolve(gitDir, ref);
    if (!resolved) throw new NotFoundException('ref_not_found');
    return resolved.oid;
  }

  /** What every view needs: the latest stable release and the repository's tags. */
  private async context(grant: Grant): Promise<{ latest: string | null; tags: Map<string, string> }> {
    const published = await this.prisma.release.findMany({
      where: { repositoryId: grant.resource.repository.id, isDraft: false, isPrerelease: false },
      select: { tagName: true },
    });
    const latest = sortSemverTagsDesc(published.map((r) => r.tagName))[0] ?? null;
    const refs = await this.reader.listRefs(await this.gitDir(grant));
    return { latest, tags: new Map(refs.tags.map((t) => [t.name, t.oid])) };
  }

  private view(r: Row, context: { latest: string | null; tags: Map<string, string> }): Release {
    const tagOid = context.tags.get(r.tagName);
    return {
      tagName: r.tagName,
      targetOid: tagOid ?? r.targetSha,
      title: r.title,
      notes: r.notes,
      prerelease: r.isPrerelease,
      draft: r.isDraft,
      latest: !r.isDraft && r.tagName === context.latest,
      tagExists: tagOid !== undefined,
      author: { username: r.author.username, displayName: r.author.displayName },
      createdAt: r.createdAt.toISOString(),
      publishedAt: r.publishedAt?.toISOString() ?? null,
    };
  }

  private canManage(grant: Grant): boolean {
    return decide(grant.access, 'release.manage') === 'allow';
  }

  private async gitDir(grant: Grant): Promise<string> {
    const { id } = grant.resource.repository;
    if (!(await this.storage.exists(id))) throw new RepositoryStorageMissingError(`repository ${id} is missing on disk`);
    return this.storage.pathFor(id);
  }

  private record(
    tx: Db,
    grant: Grant,
    auth: AuthContext,
    action: 'release.created' | 'release.updated' | 'release.published' | 'release.deleted',
    release: Pick<ReleaseRow, 'id' | 'tagName'>,
    client: ClientContext,
    metadata: Record<string, string | boolean | string[]>,
  ): Promise<void> {
    const { resource } = grant;
    return this.audit.record(tx, {
      action,
      actor: auditActorOf(auth),
      target: { type: 'release', id: release.id },
      namespaceId: resource.namespaceId,
      repositoryId: resource.repository.id,
      client,
      metadata: { repository: resource.label, tag: release.tagName, ...metadata },
    });
  }
}
