import { Injectable } from '@nestjs/common';
import {
  CODE_OWNERS_FILES_MAX,
  CODEOWNERS_MAX_BYTES,
  CODEOWNERS_PATHS,
  parseCodeOwners,
  ruleFor,
  type CodeOwnersFile,
  type CodeOwnersProblem,
  type ParsedCodeOwners,
} from '@tayyar/shared';
import type { Db } from '../../core/prisma/prisma.service.js';
import { AuditService, type AuditActor } from '../audit/audit.service.js';
import type { ClientContext } from '../../core/http/client-context.js';
import { GitReader } from '../git/git-reader.js';
import { NotificationWriter } from '../notifications/notification-writer.js';
import { decide, type ResourceContext } from '../rbac/access-policy.js';
import { AccessService } from '../rbac/access.service.js';

/** A user who may review here (ADR-073 §4). */
export interface Owner {
  id: string;
  username: string;
}

/** A changed file and its owners who may review, the author left out. */
export interface OwnedFile {
  path: string;
  owners: Owner[];
}

export interface Ownership {
  /** the CODEOWNERS read on the target; null = none */
  source: { path: string; commit: string } | null;
  files: OwnedFile[];
  /** more changed files than CODE_OWNERS_FILES_MAX (or too much output) */
  truncated: boolean;
}

type PullLike = { id: string; number: number; title: string; authorId: string; targetBranch: string; baseSha: string; headSha: string; isDraft: boolean; state: string };

const CACHE_SIZE = 200;

/** A small map that forgets its oldest entry (the blame cache does the same). */
class Lru<V> {
  private readonly map = new Map<string, V>();
  get(key: string): V | undefined {
    const v = this.map.get(key);
    if (v !== undefined) {
      this.map.delete(key);
      this.map.set(key, v);
    }
    return v;
  }
  set(key: string, v: V): void {
    this.map.delete(key);
    this.map.set(key, v);
    if (this.map.size > CACHE_SIZE) this.map.delete(this.map.keys().next().value!);
  }
}

/**
 * Code owners (ADR-073): the CODEOWNERS of the target branch, the owners
 * of a pull request's changed files, and asking them to review. Below
 * pull requests and ref updates: depends on Git, access, notifications
 * and audit only.
 */
@Injectable()
export class CodeOwnersService {
  private readonly files = new Lru<{ path: string | null; parsed: ParsedCodeOwners }>();
  private readonly changes = new Lru<{ paths: string[]; truncated: boolean }>();

  constructor(
    private readonly reader: GitReader,
    private readonly access: AccessService,
    private readonly notifications: NotificationWriter,
    private readonly audit: AuditService,
  ) {}

  /** The CODEOWNERS of a commit, parsed (ADR-073 §1); cached by commit, which never changes. */
  async parsedAt(gitDir: string, commit: string): Promise<{ path: string | null; parsed: ParsedCodeOwners }> {
    const cached = this.files.get(`${gitDir}\0${commit}`);
    if (cached) return cached;
    let found: { path: string | null; parsed: ParsedCodeOwners } = { path: null, parsed: { rules: [], problems: [] } };
    for (const path of CODEOWNERS_PATHS) {
      const entry = await this.reader.entryAt(gitDir, commit, path);
      if (!entry || entry.kind !== 'blob' || entry.size === null) continue;
      if (entry.size > CODEOWNERS_MAX_BYTES) {
        found = { path, parsed: { rules: [], problems: [{ line: null, kind: 'too_large', value: null }] } };
      } else {
        const text = (await this.reader.readBlob(gitDir, entry.oid, CODEOWNERS_MAX_BYTES + 1)).toString('utf8');
        found = { path, parsed: parseCodeOwners(text) };
      }
      break;
    }
    this.files.set(`${gitDir}\0${commit}`, found);
    return found;
  }

  /** The file of a ref and what is wrong in it, owners that cannot review here included (ADR-073 §7). */
  async check(db: Db, gitDir: string, ctx: ResourceContext, ref: string, commit: string): Promise<CodeOwnersFile> {
    const { path, parsed } = await this.parsedAt(gitDir, commit);
    const names = [...new Set(parsed.rules.flatMap((r) => r.owners))];
    const valid = await this.eligible(db, ctx, names);
    const unknown: CodeOwnersProblem[] = parsed.rules.flatMap((r) =>
      r.owners.filter((o) => !valid.has(o)).map((o): CodeOwnersProblem => ({ line: r.line, kind: 'unknown_owner', value: `@${o}` })),
    );
    const problems = [...parsed.problems, ...unknown].sort((a, b) => (a.line ?? 0) - (b.line ?? 0));
    return { ref, path, problems };
  }

  /**
   * The changed files of a pull request with their owners who may review,
   * the author left out (ADR-073 §3–4): CODEOWNERS of the target branch as
   * it is now, changes from the merge base to the head.
   */
  async ownership(db: Db, gitDir: string, ctx: ResourceContext, pr: PullLike): Promise<Ownership> {
    const target = await this.reader.branchOid(gitDir, pr.targetBranch);
    if (!target) return { source: null, files: [], truncated: false };
    const { path, parsed } = await this.parsedAt(gitDir, target);
    if (!path) return { source: null, files: [], truncated: false };
    const key = `${gitDir}\0${pr.baseSha}\0${pr.headSha}`;
    let changed = this.changes.get(key);
    if (!changed) {
      changed = await this.reader.changedPaths(gitDir, pr.baseSha, pr.headSha, CODE_OWNERS_FILES_MAX);
      this.changes.set(key, changed);
    }
    const byFile = changed.paths.map((p) => ({ path: p, names: ruleFor(parsed.rules, p)?.owners ?? [] }));
    const valid = await this.eligible(db, ctx, [...new Set(byFile.flatMap((f) => f.names))]);
    const files = byFile.map((f) => ({
      path: f.path,
      owners: f.names.flatMap((n) => {
        const o = valid.get(n);
        return o && o.id !== pr.authorId ? [o] : [];
      }),
    }));
    return { source: { path, commit: target }, files, truncated: changed.truncated };
  }

  /**
   * Asks the owners of the changed files to review (ADR-073 §5): open, not
   * draft; owners not yet on the list, within the reviewer limit. They are
   * told like any requested reviewer; the event is the platform's.
   */
  async request(
    tx: Db,
    input: { gitDir: string; ctx: ResourceContext; repository: { id: string; namespaceId: string; label: string }; pr: PullLike; actor: Extract<AuditActor, { id: string }>; client?: ClientContext; limit: number },
  ): Promise<string[]> {
    const { pr } = input;
    if (pr.state !== 'OPEN' || pr.isDraft) return [];
    const ownership = await this.ownership(tx, input.gitDir, input.ctx, pr);
    const owners = new Map(ownership.files.flatMap((f) => f.owners).map((o) => [o.id, o]));
    if (owners.size === 0) return [];
    const current = await tx.pullRequestReviewer.findMany({ where: { pullRequestId: pr.id }, select: { userId: true } });
    const room = Math.max(0, input.limit - current.length);
    const added = [...owners.values()].filter((o) => !current.some((c) => c.userId === o.id)).slice(0, room);
    if (added.length === 0) return [];
    await tx.pullRequestReviewer.createMany({ data: added.map((o) => ({ pullRequestId: pr.id, userId: o.id, requestedById: input.actor.id, isCodeOwner: true })) });
    const reviewers = added.map((o) => o.username);
    await tx.pullRequestEvent.create({ data: { pullRequestId: pr.id, actorId: null, type: 'code_owners_requested', metadata: { reviewers } } });
    await this.audit.record(tx, {
      action: 'pull_request.code_owners_requested',
      actor: input.actor,
      target: { type: 'pull_request', id: pr.id },
      namespaceId: input.repository.namespaceId,
      repositoryId: input.repository.id,
      ...(input.client ? { client: input.client } : {}),
      metadata: { repository: input.repository.label, number: pr.number, reviewers },
    });
    await this.notifications.pullRequest(tx, {
      type: 'pull_request.review_requested',
      repository: { id: input.repository.id, label: input.repository.label },
      pullRequest: pr,
      actor: { id: input.actor.id, username: input.actor.username },
      recipients: added.map((o) => o.id),
    });
    return reviewers;
  }

  /** The repository's access context, for callers without a grant (ref updates). */
  async contextOf(db: Db, repositoryId: string): Promise<ResourceContext> {
    const repo = await db.repository.findUniqueOrThrow({
      where: { id: repositoryId },
      select: { isArchived: true, namespace: { select: { kind: true, userId: true, projectId: true } } },
    });
    return { kind: 'repository', repositoryId, namespaceKind: repo.namespace.kind, ownerUserId: repo.namespace.userId, projectId: repo.namespace.projectId, isArchived: repo.isArchived };
  }

  /** Of these user names, the active users who may approve here (ADR-073 §4), by name. */
  private async eligible(db: Db, ctx: ResourceContext, names: string[]): Promise<Map<string, Owner>> {
    const out = new Map<string, Owner>();
    if (names.length === 0) return out;
    const users = await db.user.findMany({ where: { username: { in: names }, status: 'ACTIVE' }, select: { id: true, username: true, systemRole: true } });
    for (const u of users) {
      if (decide(await this.access.resolve({ userId: u.id, systemRole: u.systemRole }, ctx), 'review.approve') === 'allow') out.set(u.username, { id: u.id, username: u.username });
    }
    return out;
  }
}
