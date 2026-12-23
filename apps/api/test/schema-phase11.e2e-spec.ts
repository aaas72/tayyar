import { randomUUID } from 'node:crypto';
import type { PrismaClient } from '../src/generated/prisma/client.js';
import type { Db } from '../src/core/prisma/prisma.service.js';
import { appClient, attempt } from './helpers/db.js';

/**
 * Phase 11 migration (ADR-058, DATABASE_DESIGN §2.5): issues, comments,
 * timeline, labels, assignees, pull request links, issue notifications and
 * the counter shared with pull requests. Every statement runs as tayyar_app in
 * an always-rolled-back transaction.
 */
describe('Phase 11 schema (e2e)', () => {
  let app: PrismaClient;

  beforeAll(() => {
    app = appClient();
  });

  afterAll(async () => {
    await app.$disconnect();
  });

  const name = () => `p11-${randomUUID().slice(0, 8)}`;

  async function fixture(tx: Db) {
    const username = name();
    const user = await tx.user.create({ data: { username, email: `${username}@example.invalid`, displayName: 'Schema Probe' } });
    const namespace = await tx.namespace.create({ data: { path: username, kind: 'USER', userId: user.id } });
    const repo = await tx.repository.create({ data: { namespaceId: namespace.id, createdById: user.id, slug: 'demo', activeSlug: 'demo' } });
    return { user, repo };
  }

  async function openIssue(tx: Db, extra: Record<string, unknown> = {}) {
    const f = await fixture(tx);
    const issue = await tx.issue.create({ data: { repositoryId: f.repo.id, number: 1, title: 'Hata', authorId: f.user.id, ...extra } });
    return { ...f, issue };
  }

  const rejected = async (run: (tx: Db) => Promise<unknown>, pattern: RegExp) => {
    const error = await attempt(app, run);
    expect(error?.message ?? 'accepted').toMatch(pattern);
  };

  describe('issues', () => {
    it('accepts an open issue and a closed one with reason, time and closer', async () => {
      expect(await attempt(app, (tx) => openIssue(tx))).toBeUndefined();
      expect(
        await attempt(app, async (tx) => {
          const { user } = await openIssue(tx);
          const { repo } = await fixture(tx);
          await tx.issue.create({
            data: { repositoryId: repo.id, number: 2, title: 'x', authorId: user.id, state: 'CLOSED', closeReason: 'NOT_PLANNED', closedAt: new Date(), closedById: user.id },
          });
        }),
      ).toBeUndefined();
    });

    it('numbers are unique per repository', async () => {
      await rejected(async (tx) => {
        const { repo, user } = await openIssue(tx);
        await tx.issue.create({ data: { repositoryId: repo.id, number: 1, title: 'again', authorId: user.id } });
      }, /Unique constraint|unique/i);
    });

    it('title 1-256, body <= 65536, number >= 1', async () => {
      await rejected((tx) => openIssue(tx, { title: '' }), /issues_title_length/);
      await rejected((tx) => openIssue(tx, { title: 'x'.repeat(257) }), /issues_title_length/);
      await rejected((tx) => openIssue(tx, { body: 'x'.repeat(65537) }), /issues_body_length/);
      await rejected((tx) => openIssue(tx, { number: 0 }), /issues_number_positive/);
    });

    it('closed fields are all set exactly while closed', async () => {
      await rejected((tx) => openIssue(tx, { state: 'CLOSED' }), /issues_closed_fields/);
      await rejected((tx) => openIssue(tx, { closeReason: 'COMPLETED' }), /issues_closed_fields/);
      await rejected(async (tx) => {
        const { issue } = await openIssue(tx);
        await tx.issue.update({ where: { id: issue.id }, data: { state: 'CLOSED', closeReason: 'COMPLETED', closedAt: new Date() } });
      }, /issues_closed_fields/);
    });
  });

  describe('comments, timeline, labels, assignees, links', () => {
    it('a comment has a body until it is deleted, then none', async () => {
      expect(
        await attempt(app, async (tx) => {
          const { issue, user } = await openIssue(tx);
          const c = await tx.issueComment.create({ data: { issueId: issue.id, authorId: user.id, body: 'yorum' } });
          await tx.issueComment.update({ where: { id: c.id }, data: { body: '', deletedAt: new Date() } });
        }),
      ).toBeUndefined();
      await rejected(async (tx) => {
        const { issue, user } = await openIssue(tx);
        await tx.issueComment.create({ data: { issueId: issue.id, authorId: user.id, body: '' } });
      }, /issue_comments_body/);
      await rejected(async (tx) => {
        const { issue, user } = await openIssue(tx);
        await tx.issueComment.create({ data: { issueId: issue.id, authorId: user.id, body: 'kalan', deletedAt: new Date() } });
      }, /issue_comments_body/);
    });

    it('timeline types are a fixed list and the application cannot change or delete events', async () => {
      await rejected(async (tx) => {
        const { issue } = await openIssue(tx);
        await tx.issueEvent.create({ data: { issueId: issue.id, type: 'renamed' } });
      }, /issue_events_type/);
      await rejected(async (tx) => {
        const { issue, user } = await openIssue(tx);
        const e = await tx.issueEvent.create({ data: { issueId: issue.id, actorId: user.id, type: 'labeled', metadata: { label: 'hata' } } });
        await tx.issueEvent.update({ where: { id: e.id }, data: { type: 'unlabeled' } });
      }, /permission denied/i);
      await rejected(async (tx) => {
        const { issue, user } = await openIssue(tx);
        const e = await tx.issueEvent.create({ data: { issueId: issue.id, actorId: user.id, type: 'closed', metadata: { reason: 'COMPLETED' } } });
        await tx.issueEvent.delete({ where: { id: e.id } });
      }, /permission denied/i);
    });

    it('label names are unique per repository ignoring case; colour and length are checked', async () => {
      await rejected(async (tx) => {
        const { repo } = await fixture(tx);
        await tx.label.create({ data: { repositoryId: repo.id, name: 'Hata', color: '#d73a4a' } });
        await tx.label.create({ data: { repositoryId: repo.id, name: 'hata', color: '#d73a4a' } });
      }, /labels_repository_id_lower_name_key|unique/i);
      expect(
        await attempt(app, async (tx) => {
          const a = await fixture(tx);
          const b = await fixture(tx);
          await tx.label.create({ data: { repositoryId: a.repo.id, name: 'hata', color: '#d73a4a' } });
          await tx.label.create({ data: { repositoryId: b.repo.id, name: 'hata', color: '#d73a4a' } });
        }),
      ).toBeUndefined();
      for (const [data, constraint] of [
        [{ name: 'x', color: 'red' }, 'labels_color_format'],
        [{ name: 'x', color: '#D73A4A' }, 'labels_color_format'],
        [{ name: '', color: '#d73a4a' }, 'labels_name_length'],
        [{ name: ' x', color: '#d73a4a' }, 'labels_name_length'],
        [{ name: 'x'.repeat(51), color: '#d73a4a' }, 'labels_name_length'],
        [{ name: 'x', color: '#d73a4a', description: 'd'.repeat(101) }, 'labels_description_length'],
      ] as const) {
        await rejected(async (tx) => {
          const { repo } = await fixture(tx);
          await tx.label.create({ data: { repositoryId: repo.id, ...data } });
        }, new RegExp(constraint));
      }
    });

    it('deleting a label removes it from issues; purging a repository removes everything', async () => {
      const error = await attempt(app, async (tx) => {
        const { issue, user, repo } = await openIssue(tx);
        const label = await tx.label.create({ data: { repositoryId: repo.id, name: 'hata', color: '#d73a4a' } });
        await tx.issueLabel.create({ data: { issueId: issue.id, labelId: label.id } });
        await tx.label.delete({ where: { id: label.id } });
        if ((await tx.issueLabel.count({ where: { issueId: issue.id } })) !== 0) throw new Error('issue label survived');

        await tx.issueAssignee.create({ data: { issueId: issue.id, userId: user.id, assignedById: user.id } });
        await tx.issueComment.create({ data: { issueId: issue.id, authorId: user.id, body: 'yorum' } });
        await tx.issueEvent.create({ data: { issueId: issue.id, actorId: user.id, type: 'assigned', metadata: { user: user.username } } });
        const n = await tx.notification.create({ data: { userId: user.id, type: 'issue.assigned', repositoryId: repo.id, issueId: issue.id } });
        // Purge: cascades run as the table owner, so the append-only timeline goes too.
        await tx.repository.delete({ where: { id: repo.id } });
        if (await tx.issue.findUnique({ where: { id: issue.id } })) throw new Error('issue survived the purge');
        if ((await tx.issueEvent.count({ where: { issueId: issue.id } })) !== 0) throw new Error('events survived the purge');
        if (await tx.notification.findUnique({ where: { id: n.id } })) throw new Error('notification survived the purge');
      });
      expect(error).toBeUndefined();
    });

    it('a pull request links to an issue at most once', async () => {
      await rejected(async (tx) => {
        const { issue, user, repo } = await openIssue(tx);
        const pull = await tx.pullRequest.create({
          data: { repositoryId: repo.id, number: 2, title: 'PR', authorId: user.id, sourceBranch: 'f', targetBranch: 'main', openSourceBranch: 'f', headSha: 'a'.repeat(40), baseSha: 'b'.repeat(40) },
        });
        await tx.pullRequestIssueLink.create({ data: { pullRequestId: pull.id, issueId: issue.id } });
        await tx.pullRequestIssueLink.create({ data: { pullRequestId: pull.id, issueId: issue.id } });
      }, /Unique constraint|unique/i);
    });
  });

  describe('notifications', () => {
    it('issue types are allowed, need a repository, and never point at a pull request too', async () => {
      expect(
        await attempt(app, async (tx) => {
          const { issue, user, repo } = await openIssue(tx);
          for (const type of ['issue.assigned', 'issue.commented', 'issue.closed', 'issue.reopened']) {
            await tx.notification.create({ data: { userId: user.id, type, repositoryId: repo.id, issueId: issue.id } });
          }
        }),
      ).toBeUndefined();
      await rejected(async (tx) => {
        const { issue, user } = await openIssue(tx);
        await tx.notification.create({ data: { userId: user.id, type: 'issue.assigned', issueId: issue.id } });
      }, /notifications_issue_has_repository/);
      await rejected(async (tx) => {
        const { issue, user, repo } = await openIssue(tx);
        const pull = await tx.pullRequest.create({
          data: { repositoryId: repo.id, number: 2, title: 'PR', authorId: user.id, sourceBranch: 'f', targetBranch: 'main', openSourceBranch: 'f', headSha: 'a'.repeat(40), baseSha: 'b'.repeat(40) },
        });
        await tx.notification.create({ data: { userId: user.id, type: 'issue.commented', repositoryId: repo.id, issueId: issue.id, pullRequestId: pull.id } });
      }, /notifications_one_subject/);
      await rejected(async (tx) => {
        const { issue, user, repo } = await openIssue(tx);
        await tx.notification.create({ data: { userId: user.id, type: 'issue.labeled', repositoryId: repo.id, issueId: issue.id } });
      }, /notifications_type/);
    });
  });

  it('the counter is shared by pull requests and issues and was renamed, not reset', async () => {
    const error = await attempt(app, async (tx) => {
      const { repo } = await fixture(tx);
      const next = () => tx.$queryRaw<{ n: number }[]>`UPDATE repositories SET next_number = next_number + 1 WHERE id = ${repo.id}::uuid RETURNING next_number - 1 AS n`;
      const [a] = await next();
      const [b] = await next();
      if (a!.n !== 1 || b!.n !== 2) throw new Error(`unexpected numbers ${a!.n}, ${b!.n}`);
      const columns = await tx.$queryRaw<{ column_name: string }[]>`SELECT column_name FROM information_schema.columns WHERE table_name = 'repositories' AND column_name LIKE 'next%'`;
      const names = columns.map((c) => c.column_name);
      // next_ci_run_number (Phase 12) is CI's own counter.
      if (!names.includes('next_number') || names.includes('next_pr_number')) throw new Error(`columns: ${columns.map((c) => c.column_name).join()}`);
      await tx.$executeRaw`UPDATE repositories SET next_number = 0 WHERE id = ${repo.id}::uuid`;
    });
    expect(error?.message).toMatch(/repositories_next_number_positive/);
  });
});
