import { randomUUID } from 'node:crypto';
import { CI_DEFAULT_IMAGE_PATTERNS } from '@tayyar/shared';
import type { PrismaClient } from '../src/generated/prisma/client.js';
import type { Db } from '../src/core/prisma/prisma.service.js';
import { appClient, attempt } from './helpers/db.js';

/**
 * Phase 12 migration (ADR-060, DATABASE_DESIGN §2.6): CI runs, jobs, steps,
 * logs, secrets, allowed images, runners, commit statuses, required checks
 * and CI notifications. Every statement runs as tayyar_app in an always
 * rolled-back transaction.
 */
describe('Phase 12 schema (e2e)', () => {
  let app: PrismaClient;

  beforeAll(() => {
    app = appClient();
  });

  afterAll(async () => {
    await app.$disconnect();
  });

  const SHA = 'a'.repeat(40);
  const name = () => `p12-${randomUUID().slice(0, 8)}`;

  async function fixture(tx: Db) {
    const username = name();
    const user = await tx.user.create({ data: { username, email: `${username}@example.invalid`, displayName: 'Schema Probe' } });
    const namespace = await tx.namespace.create({ data: { path: username, kind: 'USER', userId: user.id } });
    const repo = await tx.repository.create({ data: { namespaceId: namespace.id, createdById: user.id, slug: 'demo', activeSlug: 'demo' } });
    return { user, repo };
  }

  async function run(tx: Db, extra: Record<string, unknown> = {}) {
    const f = await fixture(tx);
    const r = await tx.ciRun.create({ data: { repositoryId: f.repo.id, number: 1, sha: SHA, branch: 'main', event: 'PUSH', triggeredById: f.user.id, ...extra } });
    return { ...f, run: r };
  }

  async function job(tx: Db, extra: Record<string, unknown> = {}) {
    const f = await run(tx);
    const j = await tx.ciJob.create({ data: { runId: f.run.id, name: 'build', image: 'node:22', timeoutMinutes: 30, ...extra } });
    return { ...f, job: j };
  }

  const rejected = async (fn: (tx: Db) => Promise<unknown>, pattern: RegExp) => {
    const error = await attempt(app, fn);
    expect(error?.message ?? 'accepted').toMatch(pattern);
  };
  const accepted = async (fn: (tx: Db) => Promise<unknown>) => expect(await attempt(app, fn)).toBeUndefined();

  it('the default images are there (ADR-060 §7)', async () => {
    const rows = await app.ciAllowedImage.findMany({ where: { createdById: null }, orderBy: { pattern: 'asc' } });
    expect(rows.map((r) => r.pattern)).toEqual([...CI_DEFAULT_IMAGE_PATTERNS].sort());
  });

  describe('ci_runs', () => {
    it('accepts a queued run and a finished one', async () => {
      await accepted((tx) => run(tx));
      await accepted((tx) => run(tx, { state: 'SUCCESS', startedAt: new Date(), finishedAt: new Date(), sha: 'b'.repeat(64) }));
    });

    it('numbers are unique per repository', async () => {
      await rejected(async (tx) => {
        const f = await run(tx);
        await tx.ciRun.create({ data: { repositoryId: f.repo.id, number: 1, sha: SHA, branch: 'x', event: 'PUSH', triggeredById: f.user.id } });
      }, /Unique constraint|unique/i);
    });

    it('sha, branch, number, finished time and state are checked', async () => {
      await rejected((tx) => run(tx, { sha: 'A'.repeat(40) }), /ci_runs_sha_format/);
      await rejected((tx) => run(tx, { sha: 'a'.repeat(39) }), /ci_runs_sha_format/);
      await rejected((tx) => run(tx, { branch: '' }), /ci_runs_branch_length/);
      await rejected((tx) => run(tx, { number: 0 }), /ci_runs_number_positive/);
      await rejected((tx) => run(tx, { state: 'FAILURE' }), /ci_runs_finished/);
      await rejected((tx) => run(tx, { finishedAt: new Date() }), /ci_runs_finished/);
      await rejected((tx) => run(tx, { state: 'SKIPPED', finishedAt: new Date() }), /ci_runs_state/);
      await rejected((tx) => run(tx, { configError: 'x'.repeat(2001) }), /ci_runs_config_error_length/);
    });
  });

  describe('ci_jobs and ci_steps', () => {
    it('accepts a job with steps and log chunks', async () => {
      await accepted(async (tx) => {
        const { job: j } = await job(tx, { env: { NODE_ENV: 'test' } });
        await tx.ciStep.create({ data: { jobId: j.id, index: 0, name: 'npm ci', script: 'npm ci' } });
        await tx.ciLogChunk.create({ data: { jobId: j.id, seq: 0, stepIndex: 0, content: 'added 1 package\n' } });
      });
    });

    it('job fields are checked', async () => {
      await rejected((tx) => job(tx, { name: 'build job' }), /ci_jobs_name_format/);
      await rejected((tx) => job(tx, { timeoutMinutes: 61 }), /ci_jobs_timeout/);
      await rejected((tx) => job(tx, { timeoutMinutes: 0 }), /ci_jobs_timeout/);
      await rejected((tx) => job(tx, { env: ['x'] }), /ci_jobs_env_object/);
      await rejected((tx) => job(tx, { image: '' }), /ci_jobs_image_length/);
      await rejected((tx) => job(tx, { state: 'CANCELLED' }), /ci_jobs_finished/);
      await rejected((tx) => job(tx, { runnerName: 'a b' }), /ci_jobs_runner_name/);
    });

    it('only a running job holds a lease', async () => {
      await rejected((tx) => job(tx, { leasedUntil: new Date() }), /ci_jobs_lease/);
      await accepted((tx) => job(tx, { state: 'RUNNING', leasedUntil: new Date(), leaseTokenHash: Buffer.alloc(32) }));
    });

    it('step and log limits', async () => {
      const step = (data: Record<string, unknown>) => async (tx: Db) => {
        const { job: j } = await job(tx);
        await tx.ciStep.create({ data: { jobId: j.id, index: 0, name: 's', script: 'x', ...data } as never });
      };
      await rejected(step({ index: 30 }), /ci_steps_index/);
      await rejected(step({ name: '' }), /ci_steps_name_length/);
      await rejected(step({ script: 'ş'.repeat(8193) }), /ci_steps_script_size/);
      await rejected(async (tx) => {
        const { job: j } = await job(tx);
        await tx.ciLogChunk.create({ data: { jobId: j.id, seq: 0, content: 'x'.repeat(65537) } });
      }, /ci_log_chunks_content_size/);
    });

    it('deleting a run removes its jobs, steps and logs; statuses keep their row', async () => {
      await accepted(async (tx) => {
        const { job: j, run: r, repo } = await job(tx);
        await tx.ciStep.create({ data: { jobId: j.id, index: 0, name: 's', script: 'x' } });
        await tx.ciLogChunk.create({ data: { jobId: j.id, seq: 0, content: 'x' } });
        const status = await tx.commitStatus.create({ data: { repositoryId: repo.id, sha: SHA, context: 'ci/build', state: 'PENDING', ciJobId: j.id } });
        await tx.ciRun.delete({ where: { id: r.id } });
        expect(await tx.ciJob.count({ where: { id: j.id } })).toBe(0);
        expect(await tx.ciStep.count({ where: { jobId: j.id } })).toBe(0);
        expect(await tx.ciLogChunk.count({ where: { jobId: j.id } })).toBe(0);
        expect((await tx.commitStatus.findUniqueOrThrow({ where: { id: status.id } })).ciJobId).toBeNull();
      });
    });
  });

  describe('ci_secrets, images, runners', () => {
    it('secret names are upper-case identifiers, unique per repository', async () => {
      const secret = (n: string) => async (tx: Db) => {
        const { repo, user } = await fixture(tx);
        await tx.ciSecret.create({ data: { repositoryId: repo.id, name: n, ciphertext: Buffer.alloc(40), keyId: 'k1', updatedById: user.id } });
        return { repo, user };
      };
      await accepted(secret('DEPLOY_TOKEN'));
      await rejected(secret('deploy_token'), /ci_secrets_name_format/);
      await rejected(secret('1TOKEN'), /ci_secrets_name_format/);
      await rejected(async (tx) => {
        const { repo, user } = await secret('A')(tx);
        await tx.ciSecret.create({ data: { repositoryId: repo.id, name: 'A', ciphertext: Buffer.alloc(40), keyId: 'k1', updatedById: user.id } });
      }, /Unique constraint|unique/i);
    });

    it('image patterns are unique; runner names and capacity are checked', async () => {
      await rejected((tx) => tx.ciAllowedImage.create({ data: { pattern: 'node:22*' } }), /Unique constraint|unique/i);
      await rejected((tx) => tx.ciAllowedImage.create({ data: { pattern: 'x:1', note: 'x'.repeat(201) } }), /ci_allowed_images_note_length/);
      await accepted((tx) => tx.ciRunner.create({ data: { name: `schema-${randomUUID().slice(0, 8)}`, version: '0.1.0', maxJobs: 2, lastSeenAt: new Date() } }));
      await rejected((tx) => tx.ciRunner.create({ data: { name: 'runner 1', version: '0.1.0', maxJobs: 2, lastSeenAt: new Date() } }), /ci_runners_name_format/);
      await rejected((tx) => tx.ciRunner.create({ data: { name: 'r', version: '0.1.0', maxJobs: 0, lastSeenAt: new Date() } }), /ci_runners_max_jobs/);
    });
  });

  describe('commit_statuses and required checks', () => {
    const status = (data: Record<string, unknown>) => async (tx: Db) => {
      const { repo } = await fixture(tx);
      await tx.commitStatus.create({ data: { repositoryId: repo.id, sha: SHA, context: 'ci/build', state: 'SUCCESS', ...data } as never });
    };

    it('accepts a status with a relative or http(s) link', async () => {
      await accepted(status({ targetUrl: '/a/b/ci/runs/1' }));
      await accepted(status({ targetUrl: 'https://ci.example.invalid/1', description: 'Geçti' }));
    });

    it('checks sha, context, description and link', async () => {
      await rejected(status({ sha: 'xyz' }), /commit_statuses_sha_format/);
      await rejected(status({ context: '' }), /commit_statuses_context_length/);
      await rejected(status({ description: 'x'.repeat(141) }), /commit_statuses_description_length/);
      await rejected(status({ targetUrl: 'javascript:alert(1)' }), /commit_statuses_target_url/);
    });

    it('a protection rule holds at most 20 required checks', async () => {
      const rule = (checks: string[]) => async (tx: Db) => {
        const { repo, user } = await fixture(tx);
        await tx.protectedBranch.create({ data: { repositoryId: repo.id, pattern: 'main', createdById: user.id, requiredStatusChecks: checks } });
      };
      await accepted(rule(['ci/build']));
      await rejected(rule(Array.from({ length: 21 }, (_, i) => `ci/${i}`)), /protected_branches_required_status_checks/);
    });
  });

  describe('notifications', () => {
    it('a CI notification names its run and repository, and nothing else', async () => {
      await accepted(async (tx) => {
        const { run: r, repo, user } = await run(tx);
        await tx.notification.create({ data: { userId: user.id, type: 'ci.run_failed', repositoryId: repo.id, ciRunId: r.id } });
      });
      await rejected(async (tx) => {
        const { run: r, user } = await run(tx);
        await tx.notification.create({ data: { userId: user.id, type: 'ci.run_failed', ciRunId: r.id } });
      }, /notifications_ci_run_has_repository/);
      await rejected(async (tx) => {
        const { run: r, repo, user } = await run(tx);
        const issue = await tx.issue.create({ data: { repositoryId: repo.id, number: 1, title: 'x', authorId: user.id } });
        await tx.notification.create({ data: { userId: user.id, type: 'ci.run_failed', repositoryId: repo.id, ciRunId: r.id, issueId: issue.id } });
      }, /notifications_one_subject/);
      await rejected(async (tx) => {
        const { user } = await fixture(tx);
        await tx.notification.create({ data: { userId: user.id, type: 'ci.unknown' } });
      }, /notifications_type/);
    });
  });
});
