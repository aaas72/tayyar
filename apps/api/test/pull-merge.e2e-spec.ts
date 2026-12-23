import { PullRequestDetailSchema, RepositorySchema } from '@tayyar/shared';
import { rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import type { User } from '../src/generated/prisma/client.js';
import { GitWriter } from '../src/modules/git/git-writer.js';
import { RepoStorage } from '../src/modules/git/repo-storage.js';
import { activeSession, as, createTestApp, createUser, type TestApp } from './helpers/app.js';
import { commitFiles, gitSync } from './helpers/git-fixture.js';

/**
 * Mergeability and merge (PHASE_6 plan P6-07, ADR-042 §6–7, ADR-021,
 * criteria F4–F6): merge commit and squash with the right parents, tree,
 * author and committer; conflicts with the file list; compare-and-swap on
 * head and target; one of two concurrent merges wins; audit like a push.
 */
describe('Pull request merge (e2e)', () => {
  let t: TestApp;
  let owner: User;
  let developer: User;
  let ns: string;
  let o: ReturnType<typeof as>;
  let d: ReturnType<typeof as>;
  let gitDir: string;
  let root: string;

  const session = async (user: User) => as(t, await activeSession(t, user));
  const api = () => `/api/v1/repos/${ns}/m`;
  const pulls = () => `${api()}/pulls`;
  const rev = (ref: string) => gitSync(gitDir, ['rev-parse', ref]);
  const show = (fmt: string, commit: string) => gitSync(gitDir, ['show', '-s', `--format=${fmt}`, commit]);
  /** Branch `name` from main with the given files (on top of the README). */
  const branch = (name: string, files: Record<string, string>, parent = rev('refs/heads/main'), message = `Change on ${name}`) =>
    commitFiles(
      gitDir,
      [{ path: 'README.md', content: '# m\n' }, ...Object.entries(files).map(([path, content]) => ({ path, content }))],
      { branch: name, parent, message },
    );
  const open = async (source: string, extra: object = {}) =>
    PullRequestDetailSchema.parse((await d.post(pulls(), { title: `PR ${source}`, source, target: 'main', ...extra }).expect(201)).body);

  beforeAll(async () => {
    t = await createTestApp();
    owner = await createUser(t);
    developer = await createUser(t);
    ns = owner.username;
    await t.prisma.namespace.create({ data: { path: ns, kind: 'USER', userId: owner.id } });
    o = await session(owner);
    const repo = RepositorySchema.parse((await o.post(`/api/v1/repos/${ns}`, { slug: 'm', initReadme: true }).expect(201)).body);
    gitDir = t.app.get(RepoStorage).pathFor(repo.id);
    // main: README + shared.txt
    root = branch('main', { 'shared.txt': 'base\n' }, rev('refs/heads/main'), 'base');
    await o.post(`${api()}/collaborators`, { username: developer.username, role: 'DEVELOPER' }).expect(201);
    d = await session(developer);
  });

  afterAll(async () => {
    await t.close();
  });

  it('detail reports a clean pull request as mergeable', async () => {
    branch('feat/merge', { 'shared.txt': 'base\n', 'a.txt': 'a\n' });
    const pr = await open('feat/merge');
    expect(pr.mergeability).toMatchObject({ status: 'mergeable', reason: null, conflicts: [] });
  });

  it('merge commit: two parents (target, head), merged tree, author = merger, committer = platform; audited like a push (F4)', async () => {
    // main moves on, so a real merge is needed
    const mainBefore = branch('main', { 'shared.txt': 'base\n', 'main.txt': 'm\n' }, root, 'main moves');
    const pr = PullRequestDetailSchema.parse((await d.get(`${pulls()}/1`).expect(200)).body);
    const res = await o.post(`${pulls()}/1/merge`, { method: 'merge', expectedHeadOid: pr.headOid }).expect(200);
    const merged = PullRequestDetailSchema.parse(res.body);
    expect(merged).toMatchObject({ state: 'merged', mergeMethod: 'merge', mergedBy: { username: owner.username }, mergeability: null });
    const commit = rev('refs/heads/main');
    expect(merged.mergeCommitOid).toBe(commit);
    expect(show('%P', commit)).toBe(`${mainBefore} ${pr.headOid}`);
    expect(gitSync(gitDir, ['ls-tree', '--name-only', commit]).split('\n').sort()).toEqual(['README.md', 'a.txt', 'main.txt', 'shared.txt']);
    expect(show('%an <%ae>', commit)).toBe(`${owner.displayName} <${owner.email}>`);
    expect(show('%cn <%ce>', commit)).toBe('Tayyar <noreply@tayyar.invalid>');
    expect(gitSync(gitDir, ['log', '-1', '--format=%B', commit])).toBe(`Merge pull request #1 from feat/merge\n\nPR feat/merge`);

    const row = await t.prisma.pullRequest.findFirstOrThrow({ where: { number: 1, authorId: developer.id }, include: { events: { orderBy: { createdAt: 'asc' } } } });
    expect(row.events.at(-1)).toMatchObject({ type: 'merged', actorId: owner.id, metadata: { via: 'web', method: 'merge', commit } });
    const audits = await t.prisma.auditLog.findMany({ where: { actorId: owner.id, action: { in: ['pull_request.merged', 'git.push'] } }, orderBy: { seq: 'asc' } });
    expect(audits.map((a) => a.action)).toEqual(['pull_request.merged', 'git.push']);
    expect(audits[1]!.metadata).toMatchObject({ transport: 'web', refs: [{ ref: 'refs/heads/main', oldOid: mainBefore, newOid: commit, forced: false }] });
    const repo = await t.prisma.repository.findUniqueOrThrow({ where: { id: row.repositoryId } });
    expect(repo.pushedAt).not.toBeNull();
  });

  it('squash: one parent, the same tree, the default message lists the commits; an edited message is kept', async () => {
    const c1 = branch('feat/squash', { 's.txt': '1\n' }, rev('refs/heads/main'), 'first step');
    branch('feat/squash', { 's.txt': '2\n' }, c1, 'second step');
    const pr = await open('feat/squash');
    const target = rev('refs/heads/main');
    await d.post(`${pulls()}/${pr.number}/merge`, { method: 'squash', expectedHeadOid: pr.headOid }).expect(200);
    const commit = rev('refs/heads/main');
    expect(show('%P', commit)).toBe(target);
    expect(gitSync(gitDir, ['rev-parse', `${commit}^{tree}`])).toBe(gitSync(gitDir, ['rev-parse', `${pr.headOid}^{tree}`]));
    expect(gitSync(gitDir, ['log', '-1', '--format=%B', commit])).toBe(`PR feat/squash (#${pr.number})\n\n* first step\n* second step`);
    expect(show('%an', commit)).toBe(developer.displayName);

    branch('feat/msg', { 'msg.txt': 'x\n' });
    const pr2 = await open('feat/msg');
    await d.post(`${pulls()}/${pr2.number}/merge`, { method: 'squash', expectedHeadOid: pr2.headOid, message: 'Özel mesaj\n\nAyrıntı' }).expect(200);
    expect(gitSync(gitDir, ['log', '-1', '--format=%B', 'refs/heads/main'])).toBe('Özel mesaj\n\nAyrıntı');
  });

  it('conflicts: detail lists the files, merge answers 409 merge_conflict with them, nothing moves (F6)', async () => {
    branch('feat/conflict', { 'shared.txt': 'theirs\n' }, root);
    const pr = await open('feat/conflict');
    branch('main', { 'shared.txt': 'ours\n', 'main.txt': 'm\n', 'a.txt': 'a\n', 's.txt': '2\n', 'msg.txt': 'x\n' }, rev('refs/heads/main'), 'main edits shared');
    const view = PullRequestDetailSchema.parse((await d.get(`${pulls()}/${pr.number}`).expect(200)).body);
    expect(view.mergeability).toMatchObject({ status: 'conflict', reason: null, conflicts: ['shared.txt'] });
    const before = rev('refs/heads/main');
    const res = await d.post(`${pulls()}/${pr.number}/merge`, { method: 'merge', expectedHeadOid: pr.headOid }).expect(409);
    expect(res.body).toMatchObject({ message: 'merge_conflict', conflicts: ['shared.txt'] });
    expect(rev('refs/heads/main')).toBe(before);
    expect((await d.get(`${pulls()}/${pr.number}`).expect(200)).body.state).toBe('open');
  });

  it('head_changed: a stale expected head, or a source that moved without the pull request knowing (F5)', async () => {
    const head = branch('feat/head', { 'h.txt': '1\n' });
    const pr = await open('feat/head');
    expect((await d.post(`${pulls()}/${pr.number}/merge`, { method: 'merge', expectedHeadOid: root }).expect(409)).body.message).toBe('head_changed');
    // the branch moves behind the platform's back (no post-receive)
    gitSync(gitDir, ['update-ref', 'refs/heads/feat/head', branch('tmp/x', { 'h.txt': '2\n' }, head)]);
    expect((await d.post(`${pulls()}/${pr.number}/merge`, { method: 'merge', expectedHeadOid: head }).expect(409)).body.message).toBe('head_changed');
  });

  it('target_changed: a push to the target while the merge runs leaves the push in place (F5)', async () => {
    branch('feat/race', { 'r.txt': 'r\n' });
    const pr = await open('feat/race');
    const writer = t.app.get(GitWriter);
    const original = writer.commitTree.bind(writer);
    let pushed = '';
    const spy = vi.spyOn(writer, 'commitTree').mockImplementation(async (dir, opts) => {
      const commit = await original(dir, opts);
      pushed = branch('main', { 'race.txt': 'pushed meanwhile\n' }, rev('refs/heads/main'), 'concurrent push');
      return commit;
    });
    try {
      expect((await d.post(`${pulls()}/${pr.number}/merge`, { method: 'merge', expectedHeadOid: pr.headOid }).expect(409)).body.message).toBe('target_changed');
    } finally {
      spy.mockRestore();
    }
    expect(rev('refs/heads/main')).toBe(pushed);
    const view = PullRequestDetailSchema.parse((await d.get(`${pulls()}/${pr.number}`).expect(200)).body);
    expect(view.state).toBe('open');
    // retrying against the new target works
    await d.post(`${pulls()}/${pr.number}/merge`, { method: 'merge', expectedHeadOid: pr.headOid }).expect(200);
    expect(show('%P', rev('refs/heads/main')).split(' ')[0]).toBe(pushed);
  });

  it('two concurrent merges of one pull request: exactly one succeeds (F5)', async () => {
    branch('feat/twice', { 't.txt': 't\n' });
    const pr = await open('feat/twice');
    const before = rev('refs/heads/main');
    const results = await Promise.all([
      d.post(`${pulls()}/${pr.number}/merge`, { method: 'merge', expectedHeadOid: pr.headOid }),
      o.post(`${pulls()}/${pr.number}/merge`, { method: 'squash', expectedHeadOid: pr.headOid }),
    ]);
    expect(results.map((r) => r.status).sort((a, b) => a - b)).toEqual([200, 409]);
    expect(['pull_request_merged', 'target_changed']).toContain(results.find((r) => r.status === 409)!.body.message);
    const after = rev('refs/heads/main');
    expect(show('%P', after).split(' ')[0]).toBe(before);
    expect(await t.prisma.auditLog.count({ where: { action: 'pull_request.merged', metadata: { path: ['number'], equals: pr.number }, repositoryId: (await t.prisma.pullRequest.findFirstOrThrow({ where: { number: pr.number, authorId: developer.id } })).repositoryId } })).toBe(1);
  });

  it('merging one pull request also merges another whose head the target now contains', async () => {
    const bottom = branch('stack/bottom', { 'b.txt': 'b\n' });
    const top = branch('stack/top', { 'b.txt': 'b\n', 'c.txt': 'c\n' }, bottom);
    const prBottom = await open('stack/bottom');
    const prTop = await open('stack/top');
    expect(prTop.headOid).toBe(top);
    await d.post(`${pulls()}/${prTop.number}/merge`, { method: 'merge', expectedHeadOid: top }).expect(200);
    const view = PullRequestDetailSchema.parse((await d.get(`${pulls()}/${prBottom.number}`).expect(200)).body);
    expect(view).toMatchObject({ state: 'merged', mergeMethod: null, mergedBy: { username: developer.username } });
    const last = await t.prisma.pullRequestEvent.findFirstOrThrow({ where: { pullRequest: { number: prBottom.number, authorId: developer.id } }, orderBy: { createdAt: 'desc' } });
    expect(last).toMatchObject({ type: 'merged', metadata: { via: 'contained' } });
  });

  it('after the merge the source branch can be deleted and restored through the branch API; the pull request records both', async () => {
    const head = branch('feat/cleanup', { 'z.txt': 'z\n' });
    const pr = await open('feat/cleanup');
    await d.post(`${pulls()}/${pr.number}/merge`, { method: 'squash', expectedHeadOid: head }).expect(200);
    await d.delete(`${api()}/branches/feat/cleanup?expectedOid=${head}`).expect(204);
    let view = PullRequestDetailSchema.parse((await d.get(`${pulls()}/${pr.number}`).expect(200)).body);
    expect(view).toMatchObject({ state: 'merged', sourceExists: false });
    await d.post(`${api()}/branches`, { name: 'feat/cleanup', from: head }).expect(201);
    view = PullRequestDetailSchema.parse((await d.get(`${pulls()}/${pr.number}`).expect(200)).body);
    expect(view.sourceExists).toBe(true);
    const events = await t.prisma.pullRequestEvent.findMany({ where: { pullRequest: { number: pr.number, authorId: developer.id } }, orderBy: { createdAt: 'asc' } });
    expect(events.map((e) => e.type)).toEqual(['opened', 'merged', 'branch_deleted', 'branch_restored']);
    expect(events[2]).toMatchObject({ actorId: developer.id, metadata: { branch: 'feat/cleanup', role: 'source', oid: head } });
  });

  it('drafts and closed pull requests cannot be merged; merge needs pull_request.merge', async () => {
    branch('feat/draft', { 'd.txt': 'd\n' });
    const draft = await open('feat/draft', { draft: true });
    expect(draft.mergeability).toMatchObject({ status: 'blocked', reason: 'draft', conflicts: [] });
    expect((await d.post(`${pulls()}/${draft.number}/merge`, { method: 'merge', expectedHeadOid: draft.headOid }).expect(409)).body.message).toBe('pull_request_draft');
    await d.post(`${pulls()}/${draft.number}/close`).expect(200);
    expect((await d.post(`${pulls()}/${draft.number}/merge`, { method: 'merge', expectedHeadOid: draft.headOid }).expect(409)).body.message).toBe('pull_request_not_open');
    expect((await d.post(`${pulls()}/1/merge`, { method: 'merge', expectedHeadOid: root }).expect(409)).body.message).toBe('pull_request_merged');

    branch('feat/perm', { 'p.txt': 'p\n' });
    const pr = await open('feat/perm');
    const reporter = await createUser(t);
    await o.post(`${api()}/collaborators`, { username: reporter.username, role: 'REPORTER' }).expect(201);
    const r = await session(reporter);
    expect((await r.post(`${pulls()}/${pr.number}/merge`, { method: 'merge', expectedHeadOid: pr.headOid }).expect(403)).body.message).toBe('insufficient_permission');
    const stranger = await session(await createUser(t));
    await stranger.post(`${pulls()}/${pr.number}/merge`, { method: 'merge', expectedHeadOid: pr.headOid }).expect(404);
    await d.post(`${pulls()}/${pr.number}/merge`, { method: 'rebase', expectedHeadOid: pr.headOid }).expect(400);
    await d.post(`${pulls()}/${pr.number}/merge`, { method: 'merge' }).expect(400);
    await d.post(`${pulls()}/${pr.number}/merge`, { method: 'merge', expectedHeadOid: pr.headOid, message: '   ' }).expect(400);
  });

  it('write freeze: blocked in the detail, 503 on merge; archived: blocked and 403', async () => {
    const pr = (await d.get(`${pulls()}?state=open`).expect(200)).body.items.find((p: { source: string }) => p.source === 'feat/perm') as { number: number; headOid: string };
    const freeze = join(t.gitRoot, 'write-freeze');
    writeFileSync(freeze, '');
    try {
      expect((await d.get(`${pulls()}/${pr.number}`).expect(200)).body.mergeability).toMatchObject({ status: 'blocked', reason: 'write_freeze', conflicts: [] });
      expect((await d.post(`${pulls()}/${pr.number}/merge`, { method: 'merge', expectedHeadOid: pr.headOid }).expect(503)).body.message).toBe('write_freeze');
    } finally {
      rmSync(freeze);
    }
    await o.post(`${api()}/archive`).expect(200);
    try {
      expect((await d.get(`${pulls()}/${pr.number}`).expect(200)).body.mergeability).toMatchObject({ status: 'blocked', reason: 'archived', conflicts: [] });
      await d.post(`${pulls()}/${pr.number}/merge`, { method: 'merge', expectedHeadOid: pr.headOid }).expect(403);
    } finally {
      await o.post(`${api()}/unarchive`).expect(200);
    }
  });

  it('required checks (ADR-060 §10): missing, pending or failed on the head block with 409 merge_blocked; success lets it through; a new head needs them again', async () => {
    const repositoryId = (await t.prisma.repository.findFirstOrThrow({ where: { slug: 'm', namespace: { path: ns } } })).id;
    const rule = (await o.post(`${api()}/branch-protections`, { pattern: 'main', requirePullRequest: false, requiredApprovals: 0, requiredStatusChecks: ['ci/build', 'ci/lint'] }).expect(201)).body as { id: string };
    try {
      branch('feat/checks', { 'shared.txt': 'base\n', 'checks.txt': 'c\n' });
      let pr = await open('feat/checks');
      const status = (context: string, state: 'PENDING' | 'SUCCESS' | 'FAILURE', sha = pr.headOid) =>
        t.prisma.commitStatus.create({ data: { repositoryId, sha, context, state, description: state } });
      const merge = (expected = 409) => d.post(`${pulls()}/${pr.number}/merge`, { method: 'merge', expectedHeadOid: pr.headOid }).expect(expected);
      const detail = async () => PullRequestDetailSchema.parse((await d.get(`${pulls()}/${pr.number}`).expect(200)).body);

      expect((await detail()).mergeability).toMatchObject({
        status: 'blocked',
        reason: 'requirements',
        requirements: { requiredChecks: [{ context: 'ci/build', state: null }, { context: 'ci/lint', state: null }], missingChecks: ['ci/build', 'ci/lint'], satisfied: false },
      });
      expect((await merge()).body).toMatchObject({ message: 'merge_blocked', reasons: ['status_checks'], requirements: { missingChecks: ['ci/build', 'ci/lint'] } });

      await status('ci/build', 'PENDING');
      await status('ci/lint', 'SUCCESS');
      expect((await merge()).body.requirements.requiredChecks).toEqual([
        { context: 'ci/build', state: 'pending' },
        { context: 'ci/lint', state: 'success' },
      ]);
      await status('ci/build', 'FAILURE');
      expect((await merge()).body.requirements.missingChecks).toEqual(['ci/build']);
      // a success on another commit does not count
      await status('ci/build', 'SUCCESS', rev('refs/heads/main'));
      expect((await merge()).body.requirements.missingChecks).toEqual(['ci/build']);

      // A new head (as RefUpdates records it after a push) starts without checks.
      await status('ci/build', 'SUCCESS');
      expect((await detail()).mergeability).toMatchObject({ status: 'mergeable', requirements: { missingChecks: [], satisfied: true } });
      const next = branch('feat/checks', { 'shared.txt': 'base\n', 'checks.txt': 'c2\n' }, pr.headOid, 'second');
      await t.prisma.pullRequest.update({ where: { repositoryId_number: { repositoryId, number: pr.number } }, data: { headSha: next } });
      pr = await detail();
      expect(pr.mergeability?.requirements.missingChecks).toEqual(['ci/build', 'ci/lint']);
      await status('ci/build', 'SUCCESS');
      await status('ci/lint', 'SUCCESS');
      expect(PullRequestDetailSchema.parse((await merge(200)).body).state).toBe('merged');
    } finally {
      await o.delete(`${api()}/branch-protections/${rule.id}`).expect(204);
    }
  });
});
