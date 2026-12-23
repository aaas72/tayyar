import { Inject, Injectable, NotFoundException, UnprocessableEntityException } from '@nestjs/common';
import { previousSemverTag, RELEASE_NOTES_LIST_LIMIT, RELEASE_NOTES_RANGE_LIMIT, type GeneratedNotes, type GenerateNotesRequestSchema } from '@tayyar/shared';
import type { z } from 'zod';
import { APP_CONFIG } from '../../core/config/config.module.js';
import type { AppConfig } from '../../core/config/env.js';
import { localeOr } from '../../core/i18n/server-text.js';
import { PrismaService } from '../../core/prisma/prisma.service.js';
import { GitReader } from '../git/git-reader.js';
import { RepositoryStorageMissingError } from '../git/git.errors.js';
import { RepoStorage } from '../git/repo-storage.js';
import { assertGranted, type ResourceGrant } from '../rbac/permission.guard.js';
import type { ResolvedRepository } from '../repositories/repository.resolver.js';
import { buildReleaseNotes } from './release-notes.js';

type Grant = ResourceGrant<ResolvedRepository>;

/**
 * Release notes draft (ADR-044 §7): pull requests merged and commits made
 * since the previous SemVer tag. Nothing is stored; the form puts the text
 * into the notes for the user to edit.
 */
@Injectable()
export class ReleaseNotesService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly reader: GitReader,
    private readonly storage: RepoStorage,
    @Inject(APP_CONFIG) private readonly config: AppConfig,
  ) {}

  /** The headings are in the requesting person's account language, else the installation's (ADR-084). */
  async generate(grant: Grant, body: z.infer<typeof GenerateNotesRequestSchema>, accountLocale?: string | null): Promise<GeneratedNotes> {
    assertGranted(grant, 'release.manage');
    const locale = localeOr(accountLocale, this.config.TAYYAR_DEFAULT_LOCALE);
    const repositoryId = grant.resource.repository.id;
    const gitDir = await this.gitDir(grant);

    // The release's commit: its tag, the requested target, or a draft's stored target.
    let head = await this.reader.tagCommit(gitDir, body.tagName);
    if (!head && body.target !== undefined) {
      head = (await this.reader.resolve(gitDir, body.target))?.oid ?? null;
      if (!head) throw new NotFoundException('ref_not_found');
    }
    if (!head) {
      const draft = await this.prisma.release.findUnique({ where: { repositoryId_tagName: { repositoryId, tagName: body.tagName } }, select: { targetSha: true } });
      head = draft?.targetSha ?? null;
    }
    if (!head) throw new UnprocessableEntityException('target_required');

    const tags = await this.reader.listRefs(gitDir).then((refs) => refs.tags.map((t) => t.name));
    const previousTag = body.previousTag ?? previousSemverTag(body.tagName, tags);
    let previous: string | null = null;
    if (previousTag) {
      previous = await this.reader.tagCommit(gitDir, previousTag);
      if (!previous) throw new NotFoundException('tag_not_found');
    }
    const revs = previous ? [head, `^${previous}`] : [head];

    const range = await this.reader.revList(gitDir, revs, { limit: RELEASE_NOTES_RANGE_LIMIT + 1 });
    const inRange = range.slice(0, RELEASE_NOTES_RANGE_LIMIT);
    const pulls = await this.prisma.pullRequest.findMany({
      where: {
        repositoryId,
        state: 'MERGED',
        OR: [{ mergeCommitSha: { in: inRange } }, { mergeCommitSha: null, headSha: { in: inRange } }],
      },
      select: { number: true, title: true, author: { select: { username: true } } },
      orderBy: { number: 'asc' },
      take: RELEASE_NOTES_LIST_LIMIT + 1,
    });
    const nonMerge = await this.reader.revList(gitDir, revs, { limit: RELEASE_NOTES_RANGE_LIMIT + 1, noMerges: true });
    const commits = await this.reader.log(gitDir, revs, { limit: RELEASE_NOTES_LIST_LIMIT, noMerges: true });
    const truncated = range.length > RELEASE_NOTES_RANGE_LIMIT || pulls.length > RELEASE_NOTES_LIST_LIMIT || nonMerge.length > RELEASE_NOTES_LIST_LIMIT;
    const shownPulls = pulls.slice(0, RELEASE_NOTES_LIST_LIMIT);

    return {
      previousTag,
      markdown: buildReleaseNotes({
        tagName: body.tagName,
        previousTag,
        pulls: shownPulls.map((p) => ({ number: p.number, title: p.title, author: p.author.username })),
        commits: commits.map((c) => ({ oid: c.oid, subject: c.subject, authorName: c.authorName })),
        truncated,
      }, locale),
      commitCount: Math.min(nonMerge.length, RELEASE_NOTES_RANGE_LIMIT),
      pullRequestCount: shownPulls.length,
      truncated,
    };
  }

  private async gitDir(grant: Grant): Promise<string> {
    const { id } = grant.resource.repository;
    if (!(await this.storage.exists(id))) throw new RepositoryStorageMissingError(`repository ${id} is missing on disk`);
    return this.storage.pathFor(id);
  }
}
