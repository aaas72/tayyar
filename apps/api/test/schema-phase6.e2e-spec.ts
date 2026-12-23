import { randomUUID } from 'node:crypto';
import type { PrismaClient } from '../src/generated/prisma/client.js';
import type { Db } from '../src/core/prisma/prisma.service.js';
import { appClient, attempt } from './helpers/db.js';

/**
 * Phase 6 migration (ADR-042, DATABASE_DESIGN §2.3–2.4): pull requests,
 * reviewers, comments, timeline events and notifications. Every statement
 * runs as tayyar_app in an always-rolled-back transaction.
 */
describe('Phase 6 schema (e2e)', () => {
  let app: PrismaClient;

  beforeAll(() => {
    app = appClient();
  });

  afterAll(async () => {
    await app.$disconnect();
  });

  const name = () => `p6-${randomUUID().slice(0, 8)}`;
  const A = 'a'.repeat(40);
  const B = 'b'.repeat(40);

  async function fixture(tx: Db) {
    const username = name();
    const user = await tx.user.create({ data: { username, email: `${username}@example.invalid`, displayName: 'Schema Probe' } });
    const namespace = await tx.namespace.create({ data: { path: username, kind: 'USER', userId: user.id } });
    const repo = await tx.repository.create({ data: { namespaceId: namespace.id, createdById: user.id, slug: 'demo', activeSlug: 'demo' } });
    return { user, repo };
  }

  type Fixture = Awaited<ReturnType<typeof fixture>>;
  const pr = (f: Fixture, extra: Record<string, unknown> = {}) => ({
    repositoryId: f.repo.id,
    number: 1,
    title: 'Başlık',
    authorId: f.user.id,
    sourceBranch: 'feature/x',
    targetBranch: 'main',
    openSourceBranch: 'feature/x',
    headSha: A,
    baseSha: B,
    ...extra,
  });

  async function openPr(tx: Db, extra: Record<string, unknown> = {}) {
    const f = await fixture(tx);
    const pull = await tx.pullRequest.create({ data: pr(f, extra) });
    return { ...f, pull };
  }

  describe('pull_requests', () => {
    it('accepts an open pull request', async () => {
      expect(await attempt(app, (tx) => openPr(tx))).toBeUndefined();
    });

    it('numbers are unique per repository', async () => {
      const error = await attempt(app, async (tx) => {
        const { user, repo } = await openPr(tx);
        await tx.pullRequest.create({ data: pr({ user, repo }, { sourceBranch: 'feature/y', openSourceBranch: 'feature/y' }) });
      });
      expect(error?.message).toMatch(/Unique constraint|number/);
    });

    it('one open pull request per source and target', async () => {
      const error = await attempt(app, async (tx) => {
        const { user, repo } = await openPr(tx);
        await tx.pullRequest.create({ data: pr({ user, repo }, { number: 2 }) });
      });
      expect(error?.message).toMatch(/Unique constraint|open_source_branch/);
    });

    it('closed pull requests do not block a new open one for the same branches', async () => {
      const error = await attempt(app, async (tx) => {
        const f = await fixture(tx);
        const closed = { state: 'CLOSED', openSourceBranch: null, closedAt: new Date() };
        await tx.pullRequest.create({ data: pr(f, closed) });
        await tx.pullRequest.create({ data: pr(f, { ...closed, number: 2 }) });
        await tx.pullRequest.create({ data: pr(f, { number: 3 }) });
      });
      expect(error).toBeUndefined();
    });

    it.each([
      ['open without the mirror column', { openSourceBranch: null }],
      ['open with a different mirror', { openSourceBranch: 'other' }],
      ['closed but still mirrored', { state: 'CLOSED', closedAt: new Date() }],
    ])('open_source_branch rule: %s', async (_name, extra) => {
      const error = await attempt(app, (tx) => openPr(tx, extra));
      expect(error?.message).toMatch(/pull_requests_open_source_branch/);
    });

    it('closed_at is set exactly when the pull request is not open', async () => {
      const open = await attempt(app, (tx) => openPr(tx, { closedAt: new Date() }));
      expect(open?.message).toMatch(/pull_requests_closed_at/);
      const closed = await attempt(app, (tx) => openPr(tx, { state: 'CLOSED', openSourceBranch: null }));
      expect(closed?.message).toMatch(/pull_requests_closed_at/);
    });

    it('a merged pull request records who and when; the method may be empty (direct push)', async () => {
      const missing = await attempt(app, (tx) => openPr(tx, { state: 'MERGED', openSourceBranch: null, closedAt: new Date() }));
      expect(missing?.message).toMatch(/pull_requests_merge_fields/);
      const directPush = await attempt(app, async (tx) => {
        const f = await fixture(tx);
        await tx.pullRequest.create({
          data: pr(f, { state: 'MERGED', openSourceBranch: null, closedAt: new Date(), mergedAt: new Date(), mergedById: f.user.id }),
        });
      });
      expect(directPush).toBeUndefined();
    });

    it('an open or closed pull request carries no merge data', async () => {
      const error = await attempt(app, (tx) => openPr(tx, { mergeMethod: 'SQUASH' }));
      expect(error?.message).toMatch(/pull_requests_merge_fields/);
      const sha = await attempt(app, (tx) => openPr(tx, { state: 'CLOSED', openSourceBranch: null, closedAt: new Date(), mergeCommitSha: A }));
      expect(sha?.message).toMatch(/pull_requests_merge_fields/);
    });

    it.each([
      ['empty title', { title: '' }, /pull_requests_title_length/],
      ['title over 256', { title: 'x'.repeat(257) }, /pull_requests_title_length/],
      ['body over 65536', { body: 'x'.repeat(65537) }, /pull_requests_body_length/],
      ['same source and target', { sourceBranch: 'main', openSourceBranch: 'main' }, /pull_requests_branches_differ/],
      ['short head sha', { headSha: 'abc' }, /pull_requests_sha_format/],
      ['upper-case base sha', { baseSha: 'B'.repeat(40) }, /pull_requests_sha_format/],
      ['number 0', { number: 0 }, /pull_requests_number_positive/],
    ])('rejects %s', async (_name, extra, message) => {
      const error = await attempt(app, (tx) => openPr(tx, extra));
      expect(error?.message).toMatch(message);
    });

    it('accepts limits exactly and SHA-256 object ids', async () => {
      const error = await attempt(app, (tx) => openPr(tx, { title: 'x'.repeat(256), body: 'x'.repeat(65536), headSha: 'c'.repeat(64) }));
      expect(error).toBeUndefined();
    });

    it('a pull request disappears with its repository (purge), not with its author', async () => {
      const purge = await attempt(app, async (tx) => {
        const { repo, pull } = await openPr(tx);
        await tx.pullRequestEvent.create({ data: { pullRequestId: pull.id, type: 'opened' } });
        await tx.repository.delete({ where: { id: repo.id } });
        if (await tx.pullRequest.findUnique({ where: { id: pull.id } })) throw new Error('pull request survived the purge');
      });
      expect(purge).toBeUndefined();
      // The author has no namespace, so only the pull request can block the delete.
      const author = await attempt(app, async (tx) => {
        const f = await fixture(tx);
        const username = name();
        const other = await tx.user.create({ data: { username, email: `${username}@example.invalid`, displayName: 'Author' } });
        await tx.pullRequest.create({ data: pr(f, { authorId: other.id }) });
        await tx.user.delete({ where: { id: other.id } });
      });
      expect(author?.message).toMatch(/pull_requests_author_id_fkey|Foreign key/);
    });
  });

  describe('pull_request_reviewers', () => {
    it('a reviewer is listed once per pull request', async () => {
      const error = await attempt(app, async (tx) => {
        const { user, pull } = await openPr(tx);
        const data = { pullRequestId: pull.id, userId: user.id, requestedById: user.id };
        await tx.pullRequestReviewer.create({ data });
        await tx.pullRequestReviewer.create({ data });
      });
      expect(error?.message).toMatch(/Unique constraint|pkey/);
    });

    it('is_required defaults to false (Phase 7 sets it)', async () => {
      const error = await attempt(app, async (tx) => {
        const { user, pull } = await openPr(tx);
        const row = await tx.pullRequestReviewer.create({ data: { pullRequestId: pull.id, userId: user.id, requestedById: user.id } });
        if (row.isRequired) throw new Error('is_required should default to false');
      });
      expect(error).toBeUndefined();
    });
  });

  describe('pr_comments', () => {
    it.each([
      ['empty body', { body: '' }],
      ['body over 65536', { body: 'x'.repeat(65537) }],
      ['deleted but body kept', { body: 'gizli', deletedAt: new Date() }],
    ])('rejects %s', async (_name, extra) => {
      const error = await attempt(app, async (tx) => {
        const { user, pull } = await openPr(tx);
        await tx.prComment.create({ data: { pullRequestId: pull.id, authorId: user.id, ...extra } });
      });
      expect(error?.message).toMatch(/pr_comments_body/);
    });

    it('a soft-deleted comment keeps its row with an empty body', async () => {
      const error = await attempt(app, async (tx) => {
        const { user, pull } = await openPr(tx);
        const c = await tx.prComment.create({ data: { pullRequestId: pull.id, authorId: user.id, body: 'yorum' } });
        await tx.prComment.update({ where: { id: c.id }, data: { body: '', deletedAt: new Date() } });
      });
      expect(error).toBeUndefined();
    });
  });

  describe('pull_request_events', () => {
    it('accepts the listed types with object metadata; actor may be the system', async () => {
      const error = await attempt(app, async (tx) => {
        const { user, pull } = await openPr(tx);
        await tx.pullRequestEvent.create({ data: { pullRequestId: pull.id, actorId: user.id, type: 'pushed', metadata: { before: A, after: B, forced: true } } });
        await tx.pullRequestEvent.create({ data: { pullRequestId: pull.id, type: 'branch_deleted', metadata: { branch: 'feature/x' } } });
      });
      expect(error).toBeUndefined();
    });

    it('rejects an unknown type', async () => {
      const error = await attempt(app, async (tx) => {
        const { pull } = await openPr(tx);
        await tx.pullRequestEvent.create({ data: { pullRequestId: pull.id, type: 'approved' } });
      });
      expect(error?.message).toMatch(/pull_request_events_type/);
    });

    it('rejects non-object metadata', async () => {
      const error = await attempt(app, async (tx) => {
        const { pull } = await openPr(tx);
        await tx.pullRequestEvent.create({ data: { pullRequestId: pull.id, type: 'opened', metadata: ['x'] } });
      });
      expect(error?.message).toMatch(/pull_request_events_metadata_object/);
    });
  });

  describe('notifications', () => {
    it('accepts a pull request notification', async () => {
      const error = await attempt(app, async (tx) => {
        const { user, repo, pull } = await openPr(tx);
        await tx.notification.create({
          data: { userId: user.id, type: 'pull_request.commented', repositoryId: repo.id, pullRequestId: pull.id, payload: { number: 1 } },
        });
      });
      expect(error).toBeUndefined();
    });

    it('rejects an unknown type, non-object payload, and a pull request without its repository', async () => {
      const type = await attempt(app, async (tx) => {
        const { user } = await fixture(tx);
        await tx.notification.create({ data: { userId: user.id, type: 'pull_request.unknown' } });
      });
      expect(type?.message).toMatch(/notifications_type/);
      const payload = await attempt(app, async (tx) => {
        const { user } = await fixture(tx);
        await tx.notification.create({ data: { userId: user.id, type: 'pull_request.merged', payload: 'x' } });
      });
      expect(payload?.message).toMatch(/notifications_payload_object/);
      const orphan = await attempt(app, async (tx) => {
        const { user, pull } = await openPr(tx);
        await tx.notification.create({ data: { userId: user.id, type: 'pull_request.merged', pullRequestId: pull.id } });
      });
      expect(orphan?.message).toMatch(/notifications_pull_request_has_repository/);
    });

    it('notifications go away with the repository (purge)', async () => {
      const error = await attempt(app, async (tx) => {
        const { user, repo, pull } = await openPr(tx);
        const n = await tx.notification.create({
          data: { userId: user.id, type: 'pull_request.closed', repositoryId: repo.id, pullRequestId: pull.id },
        });
        await tx.repository.delete({ where: { id: repo.id } });
        if (await tx.notification.findUnique({ where: { id: n.id } })) throw new Error('notification survived the purge');
      });
      expect(error).toBeUndefined();
    });
  });

  it('next_number hands out numbers atomically in the PR transaction (DATABASE_DESIGN §3)', async () => {
    const error = await attempt(app, async (tx) => {
      const { repo } = await fixture(tx);
      const first = await tx.repository.update({ where: { id: repo.id }, data: { nextNumber: { increment: 1 } }, select: { nextNumber: true } });
      const second = await tx.repository.update({ where: { id: repo.id }, data: { nextNumber: { increment: 1 } }, select: { nextNumber: true } });
      if (first.nextNumber !== 2 || second.nextNumber !== 3) throw new Error(`unexpected numbers ${first.nextNumber}, ${second.nextNumber}`);
    });
    expect(error).toBeUndefined();
  });
});
