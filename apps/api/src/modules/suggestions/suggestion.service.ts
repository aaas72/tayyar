import { ConflictException, Inject, Injectable, NotFoundException, UnprocessableEntityException } from '@nestjs/common';
import { extractSuggestion, suggestionMessage, type ApplySuggestions, type ApplySuggestionsResponse } from '@tayyar/shared';
import { CLOCK, type Clock } from '../../core/clock/clock.js';
import { APP_CONFIG } from '../../core/config/config.module.js';
import type { AppConfig } from '../../core/config/env.js';
import type { ClientContext } from '../../core/http/client-context.js';
import { localeOr } from '../../core/i18n/server-text.js';
import { PrismaService } from '../../core/prisma/prisma.service.js';
import { AuditService } from '../audit/audit.service.js';
import { auditActorOf, type AuthContext } from '../auth/auth.decorators.js';
import { GitReader } from '../git/git-reader.js';
import { RepositoryStorageMissingError } from '../git/git.errors.js';
import { RepoStorage } from '../git/repo-storage.js';
import { mapRange, parseRanges } from '../pull-requests/review-position.js';
import { assertGranted, type ResourceGrant } from '../rbac/permission.guard.js';
import type { ResolvedRepository } from '../repositories/repository.resolver.js';
import { WebCommitService } from '../web-edit/web-commit.service.js';
import { applyLineEdits, LineEditOverlapError, LineEditRangeError, type LineEdit } from './apply-text.js';

type Grant = ResourceGrant<ResolvedRepository>;

const AUDIT_PATHS = 20;
const SNIFF_BYTES = 8000;
const BOM = Buffer.from([0xef, 0xbb, 0xbf]);

const unprocessable = (message: string, extra: Record<string, unknown> = {}) =>
  new UnprocessableEntityException({ statusCode: 422, error: 'Unprocessable Entity', message, ...extra });
const conflict = (message: string, extra: Record<string, unknown> = {}) => new ConflictException({ statusCode: 409, error: 'Conflict', message, ...extra });

/**
 * Applies code suggestions of line comments to a pull request's source branch
 * in one commit (ADR-072 §4–9). A sub-layer above WebEdit (the commit: branch
 * protection, secret scan, compare-and-swap, after-push work) and the pull
 * request tables (comments, threads, events), which WebEdit already depends on.
 */
@Injectable()
export class SuggestionService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly reader: GitReader,
    private readonly storage: RepoStorage,
    private readonly commits: WebCommitService,
    private readonly audit: AuditService,
    @Inject(APP_CONFIG) private readonly config: AppConfig,
    @Inject(CLOCK) private readonly clock: Clock,
  ) {}

  async apply(grant: Grant, auth: AuthContext, number: number, input: ApplySuggestions, client: ClientContext): Promise<ApplySuggestionsResponse> {
    assertGranted(grant, 'repository.push');
    const { repository } = grant.resource;
    const pr = await this.prisma.pullRequest.findUnique({ where: { repositoryId_number: { repositoryId: repository.id, number } } });
    if (!pr) throw new NotFoundException('pull_request_not_found');
    if (pr.state !== 'OPEN') throw conflict('pull_request_not_open');
    if (pr.headSha !== input.expectedHeadOid) throw conflict('head_moved');

    const rows = await this.prisma.reviewComment.findMany({
      where: { id: { in: input.comments }, pullRequestId: pr.id },
      include: { author: { select: { id: true, displayName: true, email: true } }, inReplyTo: true },
    });
    if (rows.length !== input.comments.length) throw new NotFoundException('comment_not_found');

    // what each suggestion replaces, on the commit it was written on
    const planned: Array<{ id: string; path: string; start: number; end: number; commit: string; lines: string[] }> = [];
    for (const id of input.comments) {
      const c = rows.find((r) => r.id === id)!;
      const root = c.inReplyTo ?? c;
      if (c.suggestionAppliedCommitSha !== null) throw conflict('suggestion_applied', { comment: id });
      const found = c.deletedAt === null ? extractSuggestion(c.body) : ({ kind: 'none' } as const);
      if (found.kind === 'none') throw unprocessable('suggestion_missing', { comment: id });
      if (found.kind === 'many') throw unprocessable('suggestion_many', { comment: id });
      if (root.side === 'OLD') throw unprocessable('suggestion_old_side', { comment: id });
      planned.push({ id, path: root.path, start: root.startLine ?? root.line, end: root.line, commit: root.commitSha, lines: found.lines });
    }

    // where those lines are now; any change in them: outdated (ADR-072 §4)
    const gitDir = await this.gitDir(grant);
    const edits = new Map<string, LineEdit[]>();
    const outdated: string[] = [];
    const diffs = new Map<string, ReturnType<typeof parseRanges> | null>();
    for (const p of planned) {
      let at: { start: number; end: number } | null = { start: p.start, end: p.end };
      if (p.commit !== pr.headSha) {
        const key = `${p.commit}:${p.path}`;
        if (!diffs.has(key)) {
          try {
            const changes = await this.reader.fileChanges(gitDir, p.commit, pr.headSha, p.path);
            diffs.set(key, changes.gone ? null : parseRanges(changes.patch));
          } catch {
            diffs.set(key, null);
          }
        }
        const ranges = diffs.get(key)!;
        at = ranges ? mapRange(p.start, p.end, ranges) : null;
      }
      if (!at) {
        outdated.push(p.id);
        continue;
      }
      edits.set(p.path, [...(edits.get(p.path) ?? []), { start: at.start, end: at.end, lines: p.lines }]);
    }
    if (outdated.length > 0) throw conflict('suggestion_outdated', { comments: outdated });

    const changes: Array<{ op: 'put'; path: string; encoding: 'utf8'; content: string }> = [];
    for (const [path, list] of edits) {
      const text = await this.readText(gitDir, pr.headSha, path);
      try {
        changes.push({ op: 'put', path, encoding: 'utf8', content: applyLineEdits(text, list) });
      } catch (err) {
        if (err instanceof LineEditOverlapError) throw unprocessable('suggestions_overlap', { path });
        if (err instanceof LineEditRangeError) throw conflict('suggestion_outdated', { comments: planned.filter((p) => p.path === path).map((p) => p.id) });
        throw err;
      }
    }

    // the suggestion authors other than the one applying, once each (ADR-072 §5)
    const coAuthors = [...new Map(rows.filter((r) => r.authorId !== auth.user.id).map((r) => [r.authorId, { name: r.author.displayName, email: r.author.email }])).values()];
    const ids = planned.map((p) => p.id);
    const roots = [...new Set(rows.map((r) => r.inReplyToId ?? r.id))];
    const paths = [...edits.keys()];

    const result = await this.commits.commit(
      grant,
      auth,
      { branch: pr.sourceBranch, baseOid: pr.headSha, message: input.message ?? suggestionMessage(ids.length, localeOr(auth.user.locale, this.config.TAYYAR_DEFAULT_LOCALE)), description: '', changes, target: { kind: 'direct' } },
      client,
      {
        coAuthors,
        within: async (tx, commit) => {
          const now = this.clock.now();
          // still unapplied only: a concurrent apply of the same suggestion keeps the first commit
          await tx.reviewComment.updateMany({
            where: { id: { in: ids }, suggestionAppliedCommitSha: null },
            data: { suggestionAppliedCommitSha: commit, suggestionAppliedById: auth.user.id, suggestionAppliedAt: now },
          });
          await tx.reviewComment.updateMany({ where: { id: { in: roots }, resolvedAt: null }, data: { resolvedAt: now, resolvedById: auth.user.id } });
          await tx.pullRequestEvent.create({ data: { pullRequestId: pr.id, actorId: auth.user.id, type: 'suggestions_applied', metadata: { commit, count: ids.length } } });
          await this.audit.record(tx, {
            action: 'pull_request.suggestions_applied',
            actor: auditActorOf(auth),
            target: { type: 'pull_request', id: pr.id },
            namespaceId: grant.resource.namespaceId,
            repositoryId: repository.id,
            client,
            metadata: { repository: grant.resource.label, number: pr.number, commit, count: ids.length, paths: paths.slice(0, AUDIT_PATHS) },
          });
        },
      },
    );
    return { commit: result.commit, applied: ids.length };
  }

  /** The file at the head as UTF-8 text (a BOM kept); binary, not UTF-8 or too large: 422. */
  private async readText(gitDir: string, commit: string, path: string): Promise<string> {
    const entry = await this.reader.entryAt(gitDir, commit, path);
    if (!entry || entry.kind !== 'blob' || entry.size === null) throw conflict('suggestion_outdated', { path });
    if (entry.size > this.config.WEB_COMMIT_MAX_FILE_BYTES) throw unprocessable('suggestion_not_text', { path });
    const bytes = await this.reader.readBlob(gitDir, entry.oid, entry.size + 1);
    if (bytes.subarray(0, SNIFF_BYTES).includes(0)) throw unprocessable('suggestion_not_text', { path });
    try {
      const bom = bytes.subarray(0, 3).equals(BOM);
      const text = new TextDecoder('utf-8', { fatal: true, ignoreBOM: true }).decode(bom ? bytes.subarray(3) : bytes);
      return bom ? `﻿${text}` : text;
    } catch {
      throw unprocessable('suggestion_not_text', { path });
    }
  }

  private async gitDir(grant: Grant): Promise<string> {
    const { id } = grant.resource.repository;
    if (!(await this.storage.exists(id))) throw new RepositoryStorageMissingError(`repository ${id} is missing on disk`);
    return this.storage.pathFor(id);
  }
}
