import { BadRequestException, ConflictException, Inject, Injectable, NotFoundException } from '@nestjs/common';
import { isValidRefName, TAG_LIST_LIMIT, type Tag, type TagList } from '@tayyar/shared';
import { CLOCK, type Clock } from '../../core/clock/clock.js';
import type { ClientContext } from '../../core/http/client-context.js';
import { PrismaService } from '../../core/prisma/prisma.service.js';
import { AuditService } from '../audit/audit.service.js';
import { auditActorOf, type AuthContext } from '../auth/auth.decorators.js';
import { GitReader, type TagEntry } from '../git/git-reader.js';
import { GitWriter } from '../git/git-writer.js';
import { RepositoryStorageMissingError } from '../git/git.errors.js';
import { RepoStorage } from '../git/repo-storage.js';
import { WriteGate } from '../git/write-gate.js';
import { decide } from '../rbac/access-policy.js';
import { assertGranted, type ResourceGrant } from '../rbac/permission.guard.js';
import type { ResolvedRepository } from '../repositories/repository.resolver.js';
import { lockRepository, publishedReleaseTags } from './release-tags.js';

/**
 * Tags through the API (ADR-044 §1-3): listing for readers; annotated tag
 * creation and deletion with tag.create, under the repository row lock, in
 * a write freeze refused. Branch protection rules never apply to tags; the
 * tag of a published release cannot be deleted.
 */
@Injectable()
export class TagsService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly reader: GitReader,
    private readonly writer: GitWriter,
    private readonly storage: RepoStorage,
    private readonly gate: WriteGate,
    private readonly audit: AuditService,
    @Inject(CLOCK) private readonly clock: Clock,
  ) {}

  async list(grant: ResourceGrant<ResolvedRepository>): Promise<TagList> {
    const gitDir = await this.gitDir(grant);
    const all = await this.reader.listTags(gitDir);
    const shown = all.slice(0, TAG_LIST_LIMIT);
    const seeDrafts = decide(grant.access, 'release.manage') === 'allow';
    const releases = await this.prisma.release.findMany({
      where: { repositoryId: grant.resource.repository.id, tagName: { in: shown.map((t) => t.name) }, ...(seeDrafts ? {} : { isDraft: false }) },
      select: { tagName: true, title: true, isDraft: true },
    });
    const byTag = new Map(releases.map((r) => [r.tagName, { title: r.title, draft: r.isDraft }]));
    return {
      tags: shown.map((t) => this.view(t, byTag.get(t.name) ?? null)),
      truncated: all.length > TAG_LIST_LIMIT,
      canManage: decide(grant.access, 'tag.create') === 'allow',
    };
  }

  async create(
    grant: ResourceGrant<ResolvedRepository>,
    auth: AuthContext,
    body: { name: string; target: string; message: string },
    client: ClientContext,
  ): Promise<Tag> {
    assertGranted(grant, 'tag.create');
    const gitDir = await this.gitDir(grant);
    await this.gate.assertWritable();
    const target = await this.reader.resolve(gitDir, body.target);
    if (!target) throw new NotFoundException('ref_not_found');
    const repositoryId = grant.resource.repository.id;
    await this.prisma.$transaction(async (tx) => {
      await lockRepository(tx, repositoryId);
      if ((await this.reader.tagRefOid(gitDir, body.name)) !== null) throw new ConflictException('tag_exists');
      const created = await this.writer.createTag(gitDir, {
        name: body.name,
        commit: target.oid,
        message: body.message,
        tagger: { name: auth.user.displayName, email: auth.user.email },
        date: this.clock.now(),
      });
      // Not there a moment ago: the name clashes with another ref (a/b next to a).
      if (!created) throw new ConflictException('ref_conflict');
      await this.record(tx, grant, auth, 'tag.created', client, { tag: body.name, commit: target.oid, target: body.target });
    });
    const tag = (await this.reader.listTags(gitDir)).find((t) => t.name === body.name);
    if (!tag) throw new NotFoundException('tag_not_found');
    return this.view(tag, null);
  }

  async remove(grant: ResourceGrant<ResolvedRepository>, auth: AuthContext, name: string, client: ClientContext): Promise<void> {
    assertGranted(grant, 'tag.create');
    if (!isValidRefName(name)) throw new BadRequestException('invalid_tag');
    const gitDir = await this.gitDir(grant);
    await this.gate.assertWritable();
    const repositoryId = grant.resource.repository.id;
    await this.prisma.$transaction(async (tx) => {
      await lockRepository(tx, repositoryId);
      const current = await this.reader.tagRefOid(gitDir, name);
      if (current === null) throw new NotFoundException('tag_not_found');
      if ((await publishedReleaseTags(tx, repositoryId, [name])).size > 0) throw new ConflictException('tag_in_release');
      const commit = await this.reader.tagCommit(gitDir, name);
      if (!(await this.writer.updateRef(gitDir, `refs/tags/${name}`, null, current))) throw new ConflictException('ref_changed');
      await this.record(tx, grant, auth, 'tag.deleted', client, { tag: name, object: current, ...(commit ? { commit } : {}) });
    });
  }

  private view(t: TagEntry, release: Tag['release']): Tag {
    return { name: t.name, commit: t.commit, annotated: t.annotated, tagger: t.tagger, subject: t.subject, release };
  }

  private async gitDir(grant: ResourceGrant<ResolvedRepository>): Promise<string> {
    const { id } = grant.resource.repository;
    if (!(await this.storage.exists(id))) throw new RepositoryStorageMissingError(`repository ${id} is missing on disk`);
    return this.storage.pathFor(id);
  }

  private record(
    tx: Parameters<AuditService['record']>[0],
    grant: ResourceGrant<ResolvedRepository>,
    auth: AuthContext,
    action: 'tag.created' | 'tag.deleted',
    client: ClientContext,
    metadata: Record<string, string>,
  ): Promise<void> {
    const { resource } = grant;
    return this.audit.record(tx, {
      action,
      actor: auditActorOf(auth),
      target: { type: 'repository', id: resource.repository.id },
      namespaceId: resource.namespaceId,
      repositoryId: resource.repository.id,
      client,
      metadata: { repository: resource.label, ...metadata },
    });
  }
}
