import { randomUUID } from 'node:crypto';
import type { PrismaClient } from '../src/generated/prisma/client.js';
import type { Db } from '../src/core/prisma/prisma.service.js';
import { appClient, attempt } from './helpers/db.js';

/**
 * Phase 7 migration (ADR-043, DATABASE_DESIGN §2.2–2.3): branch protection
 * rules, reviews, line comments, new event and notification types. Every
 * statement runs as tayyar_app in an always-rolled-back transaction.
 */
describe('Phase 7 schema (e2e)', () => {
  let app: PrismaClient;

  beforeAll(() => {
    app = appClient();
  });

  afterAll(async () => {
    await app.$disconnect();
  });

  const name = () => `p7-${randomUUID().slice(0, 8)}`;
  const A = 'a'.repeat(40);
  const B = 'b'.repeat(40);

  async function fixture(tx: Db) {
    const username = name();
    const user = await tx.user.create({ data: { username, email: `${username}@example.invalid`, displayName: 'Schema Probe' } });
    const namespace = await tx.namespace.create({ data: { path: username, kind: 'USER', userId: user.id } });
    const repo = await tx.repository.create({ data: { namespaceId: namespace.id, createdById: user.id, slug: 'demo', activeSlug: 'demo' } });
    const pull = await tx.pullRequest.create({
      data: { repositoryId: repo.id, number: 1, title: 'PR', authorId: user.id, sourceBranch: 'f', targetBranch: 'main', openSourceBranch: 'f', headSha: A, baseSha: B },
    });
    return { user, repo, pull };
  }
  type Fixture = Awaited<ReturnType<typeof fixture>>;

  const rule = (f: Fixture, extra: Record<string, unknown> = {}) => ({ repositoryId: f.repo.id, pattern: 'main', createdById: f.user.id, ...extra });
  const review = (f: Fixture, extra: Record<string, unknown> = {}) => ({ pullRequestId: f.pull.id, reviewerId: f.user.id, state: 'APPROVED' as const, commitSha: A, ...extra });
  async function comment(tx: Db, f: Fixture, extra: Record<string, unknown> = {}) {
    const r = await tx.review.create({ data: review(f, { state: 'COMMENTED' }) });
    return tx.reviewComment.create({
      data: { reviewId: r.id, pullRequestId: f.pull.id, authorId: f.user.id, path: 'a.txt', side: 'NEW', line: 3, commitSha: A, baseSha: B, body: 'satır', ...extra },
    });
  }

  describe('protected_branches', () => {
    it('defaults follow ADR-043 §1', async () => {
      let created: Record<string, unknown> = {};
      await attempt(app, async (tx) => {
        created = await tx.protectedBranch.create({ data: rule(await fixture(tx)) });
      });
      expect(created).toMatchObject({
        requirePullRequest: true,
        requiredApprovals: 1,
        dismissStaleApprovals: true,
        blockOnChangesRequested: true,
        allowForcePush: false,
        allowDeletion: false,
        pushMinRole: 'MAINTAINER',
        mergeMinRole: 'DEVELOPER',
      });
    });

    it('pattern is unique per repository', async () => {
      const error = await attempt(app, async (tx) => {
        const f = await fixture(tx);
        await tx.protectedBranch.create({ data: rule(f) });
        await tx.protectedBranch.create({ data: rule(f) });
      });
      expect(error?.message).toMatch(/Unique constraint|pattern/);
    });

    it.each([
      ['empty pattern', { pattern: '' }, 'protected_branches_pattern_length'],
      ['pattern over 255', { pattern: 'x'.repeat(256) }, 'protected_branches_pattern_length'],
      ['negative approvals', { requiredApprovals: -1 }, 'protected_branches_required_approvals'],
      ['more than 10 approvals', { requiredApprovals: 11 }, 'protected_branches_required_approvals'],
      ['unknown push role', { pushMinRole: 'REPORTER' }, 'protected_branches_push_min_role'],
      ['unknown merge role', { mergeMinRole: 'ADMIN' }, 'protected_branches_merge_min_role'],
    ])('refuses %s', async (_label, extra, constraint) => {
      const error = await attempt(app, async (tx) => {
        await tx.protectedBranch.create({ data: rule(await fixture(tx), extra) });
      });
      expect(error?.message).toContain(constraint);
    });
  });

  describe('reviews', () => {
    it('accepts every state with its fields; a system dismissal has no person', async () => {
      const error = await attempt(app, async (tx) => {
        const f = await fixture(tx);
        await tx.review.create({ data: review(f) });
        await tx.review.create({ data: review(f, { state: 'CHANGES_REQUESTED', body: 'Düzelt' }) });
        await tx.review.create({ data: review(f, { state: 'COMMENTED' }) });
        await tx.review.create({ data: review(f, { state: 'DISMISSED', dismissedAt: new Date(), dismissReason: 'stale' }) });
        await tx.review.create({ data: review(f, { state: 'DISMISSED', dismissedAt: new Date(), dismissReason: 'gerekçe', dismissedById: f.user.id }) });
      });
      expect(error).toBeUndefined();
    });

    it.each([
      ['a bad SHA', { commitSha: 'xyz' }, 'reviews_sha_format'],
      ['a body over 65536', { body: 'x'.repeat(65_537) }, 'reviews_body_length'],
      ['dismissed without a time', { state: 'DISMISSED', dismissReason: 'stale' }, 'reviews_dismissal'],
      ['dismissed without a reason', { state: 'DISMISSED', dismissedAt: new Date() }, 'reviews_dismissal'],
      ['dismissal data on an approval', { dismissedAt: new Date(), dismissReason: 'x' }, 'reviews_dismissal'],
    ])('refuses %s', async (_label, extra, constraint) => {
      const error = await attempt(app, async (tx) => {
        await tx.review.create({ data: review(await fixture(tx), extra) });
      });
      expect(error?.message).toContain(constraint);
    });
  });

  describe('review_comments', () => {
    it('accepts a thread: root, reply, resolution on the root, soft delete', async () => {
      const error = await attempt(app, async (tx) => {
        const f = await fixture(tx);
        const root = await comment(tx, f, { resolvedAt: new Date(), resolvedById: f.user.id });
        await comment(tx, f, { inReplyToId: root.id });
        await comment(tx, f, { side: 'OLD', deletedAt: new Date(), body: '' });
      });
      expect(error).toBeUndefined();
    });

    it.each([
      ['line 0', { line: 0 }, 'review_comments_line'],
      ['an empty path', { path: '' }, 'review_comments_path_length'],
      ['a bad base SHA', { baseSha: 'nope' }, 'review_comments_sha_format'],
      // 4 096 until Phase 20, which stores a range (ADR-072 §1)
      ['a long diff hunk', { diffHunk: 'x'.repeat(65_537) }, 'review_comments_diff_hunk_length'],
      ['a range that starts after its end', { startLine: 9, line: 3 }, 'review_comments_start_line'],
      ['a range of 51 lines', { startLine: 1, line: 52 }, 'review_comments_start_line'],
      ['an applied suggestion without who and when', { suggestionAppliedCommitSha: 'a'.repeat(40) }, 'review_comments_suggestion_applied'],
      ['an empty body', { body: '' }, 'review_comments_body'],
      ['a deleted comment that keeps its body', { deletedAt: new Date() }, 'review_comments_body'],
      ['a resolution without who', { resolvedAt: new Date() }, 'review_comments_resolution'],
    ])('refuses %s', async (_label, extra, constraint) => {
      const error = await attempt(app, async (tx) => {
        await comment(tx, await fixture(tx), extra);
      });
      expect(error?.message).toContain(constraint);
    });

    it('a reply cannot carry the resolution', async () => {
      const error = await attempt(app, async (tx) => {
        const f = await fixture(tx);
        const root = await comment(tx, f);
        await comment(tx, f, { inReplyToId: root.id, resolvedAt: new Date(), resolvedById: f.user.id });
      });
      expect(error?.message).toContain('review_comments_resolution');
    });

    it('deleting the root keeps the replies (in_reply_to_id SET NULL)', async () => {
      let orphan: { inReplyToId: string | null } | null = null;
      await attempt(app, async (tx) => {
        const f = await fixture(tx);
        const root = await comment(tx, f);
        const reply = await comment(tx, f, { inReplyToId: root.id });
        await tx.reviewComment.delete({ where: { id: root.id } });
        orphan = await tx.reviewComment.findUnique({ where: { id: reply.id }, select: { inReplyToId: true } });
      });
      expect(orphan).toEqual({ inReplyToId: null });
    });
  });

  describe('types', () => {
    it('accepts the review_dismissed event and the review notifications', async () => {
      const error = await attempt(app, async (tx) => {
        const f = await fixture(tx);
        await tx.pullRequestEvent.create({ data: { pullRequestId: f.pull.id, type: 'review_dismissed', metadata: { reason: 'stale' } } });
        for (const type of ['pull_request.approved', 'pull_request.changes_requested', 'pull_request.reviewed']) {
          await tx.notification.create({ data: { userId: f.user.id, type, repositoryId: f.repo.id, pullRequestId: f.pull.id } });
        }
      });
      expect(error).toBeUndefined();
    });

    it('still refuses unknown types', async () => {
      const event = await attempt(app, async (tx) => {
        await tx.pullRequestEvent.create({ data: { pullRequestId: (await fixture(tx)).pull.id, type: 'approved' } });
      });
      expect(event?.message).toContain('pull_request_events_type');
      const notification = await attempt(app, async (tx) => {
        const f = await fixture(tx);
        await tx.notification.create({ data: { userId: f.user.id, type: 'pull_request.dismissed', repositoryId: f.repo.id } });
      });
      expect(notification?.message).toContain('notifications_type');
    });
  });
});
