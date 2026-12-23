import { PullCommitsSchema, PullFilesSchema, PullRequestDetailSchema, PullRequestListSchema, RepositorySchema } from '@tayyar/shared';
import { rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import request from 'supertest';
import type { User } from '../src/generated/prisma/client.js';
import { RepoStorage } from '../src/modules/git/repo-storage.js';
import { activeSession, as, createTestApp, createUser, type TestApp } from './helpers/app.js';
import { commitFiles, gitSync } from './helpers/git-fixture.js';

/**
 * Pull request core (PHASE_6 plan P6-05, ADR-042 §1–3, §8, §12): create,
 * numbering, refs/pull/<n>/head, list, detail, edit, close, reopen, commits
 * and files; permissions per SECURITY §4.2.
 */
describe('Pull requests (e2e)', () => {
  let t: TestApp;
  let owner: User;
  let developer: User;
  let reporter: User;
  let ns: string;
  let o: ReturnType<typeof as>;
  let d: ReturnType<typeof as>;
  let r: ReturnType<typeof as>;
  let gitDir: string;
  let main: string;

  const session = async (user: User) => as(t, await activeSession(t, user));
  const base = () => `/api/v1/repos/${ns}/app`;
  const pulls = () => `${base()}/pulls`;
  /** Number of the newest pull request from `source` (concurrent creation makes the order random). */
  const numberOf = async (source: string) => {
    const row = await t.prisma.pullRequest.findFirstOrThrow({ where: { sourceBranch: source, repository: { slug: 'app', namespace: { path: ns } } }, orderBy: { number: 'desc' } });
    return row.number;
  };
  const pullRef = (n: number) => gitSync(gitDir, ['rev-parse', '--verify', '--quiet', `refs/pull/${n}/head`]);
  /** A branch with one new commit on top of main. */
  const branch = (name: string, file = `${name.replaceAll('/', '-')}.txt`, parent = main) =>
    commitFiles(gitDir, [{ path: 'README.md', content: '# app\n' }, { path: file, content: name }], { branch: name, parent, message: `Add ${file}` });

  beforeAll(async () => {
    t = await createTestApp();
    owner = await createUser(t);
    developer = await createUser(t);
    reporter = await createUser(t);
    ns = owner.username;
    await t.prisma.namespace.create({ data: { path: ns, kind: 'USER', userId: owner.id } });
    o = await session(owner);
    const repo = RepositorySchema.parse((await o.post(`/api/v1/repos/${ns}`, { slug: 'app', initReadme: true }).expect(201)).body);
    gitDir = t.app.get(RepoStorage).pathFor(repo.id);
    main = gitSync(gitDir, ['rev-parse', 'refs/heads/main']);
    await o.post(`${base()}/collaborators`, { username: developer.username, role: 'DEVELOPER' }).expect(201);
    await o.post(`${base()}/collaborators`, { username: reporter.username, role: 'REPORTER' }).expect(201);
    d = await session(developer);
    r = await session(reporter);
  });

  afterAll(async () => {
    await t.close();
  });

  it('a DEVELOPER opens a pull request: number 1, opened event, refs/pull/1/head, audit', async () => {
    const head = branch('feature/one');
    const res = await d.post(pulls(), { title: '  İlk <b>PR</b>  ', body: 'Açıklama', source: 'feature/one', target: 'main' }).expect(201);
    const pr = PullRequestDetailSchema.parse(res.body);
    expect(pr).toMatchObject({
      number: 1,
      title: 'İlk <b>PR</b>',
      body: 'Açıklama',
      state: 'open',
      isDraft: false,
      author: { username: developer.username },
      source: 'feature/one',
      target: 'main',
      headOid: head,
      baseOid: main,
      sourceExists: true,
      targetExists: true,
      commitCount: 1,
      mergeMethod: null,
      mergedBy: null,
    });
    expect(pr.viewer).toMatchObject({ canEdit: true, canClose: true, canReopen: false, canMerge: true, canComment: true, canRequestReviewers: true });
    expect(pullRef(1)).toBe(head);
    const row = await t.prisma.pullRequest.findFirstOrThrow({ where: { number: 1, repository: { slug: 'app' }, authorId: developer.id }, include: { events: true } });
    expect(row.events.map((e) => e.type)).toEqual(['opened']);
    const audit = await t.prisma.auditLog.findFirstOrThrow({ where: { action: 'pull_request.created', actorId: developer.id } });
    expect(audit).toMatchObject({ targetType: 'pull_request', targetId: row.id });
    expect(audit.metadata).toMatchObject({ repository: `${ns}/app`, number: 1, source: 'feature/one', target: 'main', draft: false });
  });

  it('one open pull request per source and target: 409', async () => {
    expect((await o.post(pulls(), { title: 'Tekrar', source: 'feature/one', target: 'main' }).expect(409)).body.message).toBe('pull_request_exists');
  });

  it('refuses missing branches, no new commits, unrelated history and invalid input', async () => {
    expect((await d.post(pulls(), { title: 'x', source: 'nope', target: 'main' }).expect(422)).body.message).toBe('source_not_found');
    expect((await d.post(pulls(), { title: 'x', source: 'feature/one', target: 'nope' }).expect(422)).body.message).toBe('target_not_found');
    gitSync(gitDir, ['update-ref', 'refs/heads/same', main]);
    expect((await d.post(pulls(), { title: 'x', source: 'same', target: 'main' }).expect(422)).body.message).toBe('no_new_commits');
    commitFiles(gitDir, [{ path: 'other.txt', content: 'other' }], { branch: 'orphan', message: 'unrelated root' });
    expect((await d.post(pulls(), { title: 'x', source: 'orphan', target: 'main' }).expect(422)).body.message).toBe('no_common_history');
    await d.post(pulls(), { title: 'x', source: 'main', target: 'main' }).expect(400);
    await d.post(pulls(), { title: '   ', source: 'feature/one', target: 'main' }).expect(400);
    await d.post(pulls(), { title: 'x'.repeat(257), source: 'feature/one', target: 'main' }).expect(400);
    await d.post(pulls(), { title: 'x', body: 'x'.repeat(65_537), source: 'feature/one', target: 'main' }).expect(400);
    await d.post(pulls(), { title: 'x', source: '../x', target: 'main' }).expect(400);
    await d.post(pulls(), { title: 'x', source: 'feature/one', target: 'main', extra: 1 }).expect(400);
    expect(await t.prisma.pullRequest.count({ where: { repository: { slug: 'app', namespace: { path: ns } } } })).toBe(1);
  });

  it('numbers stay unique under concurrent creation (F2)', async () => {
    const names = ['par/a', 'par/b', 'par/c', 'par/d', 'par/e'];
    for (const n of names) branch(n);
    const results = await Promise.all(names.map((source) => d.post(pulls(), { title: source, source, target: 'main' })));
    expect(results.map((res) => res.status)).toEqual(names.map(() => 201));
    const numbers = results.map((res) => res.body.number as number).sort((a, b) => a - b);
    expect(numbers).toEqual([2, 3, 4, 5, 6]);
    for (const res of results) expect(pullRef(res.body.number)).toBe(res.body.headOid);
  });

  it('lists newest first with counts; state filter; pages of 25', async () => {
    const list = PullRequestListSchema.parse((await r.get(pulls()).expect(200)).body);
    expect(list.items.map((p) => p.number)).toEqual([6, 5, 4, 3, 2, 1]);
    expect(list.counts).toEqual({ open: 6, closed: 0 });
    expect(list).toMatchObject({ page: 1, pageSize: 25, total: 6 });
    expect(list.items[0]).not.toHaveProperty('body');
    expect(PullRequestListSchema.parse((await r.get(`${pulls()}?state=closed`).expect(200)).body).items).toEqual([]);
    await r.get(`${pulls()}?state=bogus`).expect(400);
    await r.get(`${pulls()}?page=0`).expect(400);
  });

  it('commits (oldest first) and files (from the merge base) of a pull request', async () => {
    const first = gitSync(gitDir, ['rev-parse', 'refs/heads/feature/one']);
    const second = commitFiles(gitDir, [{ path: 'README.md', content: '# app\n' }, { path: 'feature-one.txt', content: 'feature/one\nmore\n' }], {
      branch: 'stacked',
      parent: first,
      message: 'Second <script>',
    });
    const pr = PullRequestDetailSchema.parse((await d.post(pulls(), { title: 'Stacked', source: 'stacked', target: 'main' }).expect(201)).body);
    const commits = PullCommitsSchema.parse((await r.get(`${pulls()}/${pr.number}/commits`).expect(200)).body);
    expect(commits.commits.map((c) => c.oid)).toEqual([first, second]);
    expect(commits.commits[1]!.subject).toBe('Second <script>');
    expect(commits.truncated).toBe(false);
    const files = PullFilesSchema.parse((await r.get(`${pulls()}/${pr.number}/files`).expect(200)).body);
    expect(files).toMatchObject({ baseOid: main, headOid: second });
    expect(files.diff.files.map((f) => [f.newPath, f.status])).toEqual([['feature-one.txt', 'added']]);
    expect(pr.commitCount).toBe(2);
  });

  it('unknown numbers are 404; invalid numbers are 400', async () => {
    expect((await r.get(`${pulls()}/999`).expect(404)).body.message).toBe('pull_request_not_found');
    await r.get(`${pulls()}/0`).expect(400);
    await r.get(`${pulls()}/abc`).expect(400);
    await r.get(`${pulls()}/999/commits`).expect(404);
    await d.patch(`${pulls()}/999`, { title: 'x' }).expect(404);
  });

  it('REPORTER reads and may comment, but cannot open, edit, close or merge (F7)', async () => {
    branch('rep/x');
    await r.post(pulls(), { title: 'x', source: 'rep/x', target: 'main' }).expect(403);
    const pr = PullRequestDetailSchema.parse((await r.get(`${pulls()}/1`).expect(200)).body);
    expect(pr.viewer).toMatchObject({ canEdit: false, canClose: false, canReopen: false, canMerge: false, canComment: true, canRequestReviewers: false });
    expect((await r.patch(`${pulls()}/1`, { title: 'x' }).expect(403)).body.message).toBe('insufficient_permission');
    await r.post(`${pulls()}/1/close`).expect(403);
  });

  it('a DEVELOPER who is not the author cannot edit, but may close (pull_request.merge); MAINTAINER+ edits', async () => {
    const other = await createUser(t);
    await o.post(`${base()}/collaborators`, { username: other.username, role: 'DEVELOPER' }).expect(201);
    const x = await session(other);
    const n = await numberOf('par/a');
    const view = PullRequestDetailSchema.parse((await x.get(`${pulls()}/${n}`).expect(200)).body);
    expect(view.viewer).toMatchObject({ canEdit: false, canClose: true, canMerge: true });
    await x.patch(`${pulls()}/${n}`, { title: 'başkası' }).expect(403);
    // the owner holds repository.settings
    const edited = PullRequestDetailSchema.parse((await o.patch(`${pulls()}/${n}`, { title: 'Sahip düzeltti' }).expect(200)).body);
    expect(edited.title).toBe('Sahip düzeltti');
    const closed = PullRequestDetailSchema.parse((await x.post(`${pulls()}/${n}/close`).expect(200)).body);
    expect(closed).toMatchObject({ state: 'closed' });
    expect(closed.closedAt).not.toBeNull();
  });

  it('the author edits title, body and draft; events and audit name the fields, not the text', async () => {
    const n = await numberOf('par/b');
    const res = await d.patch(`${pulls()}/${n}`, { title: 'Yeni başlık', body: 'gizli olmayan ama uzun metin', draft: true }).expect(200);
    expect(PullRequestDetailSchema.parse(res.body)).toMatchObject({ title: 'Yeni başlık', body: 'gizli olmayan ama uzun metin', isDraft: true });
    expect(res.body.viewer.canMerge).toBe(false);
    await d.patch(`${pulls()}/${n}`, { draft: false }).expect(200);
    await d.patch(`${pulls()}/${n}`, {}).expect(400);
    await d.patch(`${pulls()}/${n}`, { state: 'closed' }).expect(400);
    const events = await t.prisma.pullRequestEvent.findMany({ where: { pullRequest: { number: n, authorId: developer.id } }, orderBy: { createdAt: 'asc' } });
    expect(events.map((e) => e.type)).toEqual(['opened', 'title_changed', 'converted_to_draft', 'ready_for_review']);
    expect(events[1]!.metadata).toMatchObject({ from: 'par/b', to: 'Yeni başlık' });
    const audit = await t.prisma.auditLog.findFirstOrThrow({ where: { action: 'pull_request.updated', actorId: developer.id }, orderBy: { seq: 'desc' } });
    expect(audit.metadata).toMatchObject({ number: n, fields: ['draft'] });
    expect(JSON.stringify(await t.prisma.auditLog.findMany({ where: { action: 'pull_request.updated' }, select: { metadata: true } }))).not.toContain('gizli olmayan');
  });

  it('close and reopen: open pair freed and taken again; reopen follows the source branch', async () => {
    const n = await numberOf('par/c');
    await d.post(`${pulls()}/${n}/close`).expect(200);
    await d.post(`${pulls()}/${n}/close`).expect(409);
    // while the first one is closed, a new PR for the same pair may be opened ...
    const again = PullRequestDetailSchema.parse((await d.post(pulls(), { title: 'Yeniden', source: 'par/c', target: 'main' }).expect(201)).body);
    // ... and then the first one cannot be reopened.
    expect((await d.post(`${pulls()}/${n}/reopen`).expect(409)).body.message).toBe('pull_request_exists');
    await d.post(`${pulls()}/${again.number}/close`).expect(200);

    const moved = commitFiles(gitDir, [{ path: 'README.md', content: '# app\n' }, { path: 'par-c.txt', content: 'par/c v2' }], {
      branch: 'par/c',
      parent: gitSync(gitDir, ['rev-parse', 'refs/heads/par/c']),
      message: 'v2',
    });
    const reopened = PullRequestDetailSchema.parse((await d.post(`${pulls()}/${n}/reopen`).expect(200)).body);
    expect(reopened).toMatchObject({ state: 'open', headOid: moved, closedAt: null });
    expect(pullRef(n)).toBe(moved);
    const events = await t.prisma.pullRequestEvent.findMany({ where: { pullRequest: { number: n, authorId: developer.id } }, orderBy: { createdAt: 'asc' } });
    expect(events.map((e) => e.type)).toEqual(['opened', 'closed', 'reopened']);
    await d.post(`${pulls()}/${n}/reopen`).expect(409);
    expect(await t.prisma.auditLog.count({ where: { action: { in: ['pull_request.closed', 'pull_request.reopened'] }, actorId: developer.id } })).toBe(3);
  });

  it('reopen refuses when the source branch is gone', async () => {
    const n = await numberOf('par/d');
    await d.post(`${pulls()}/${n}/close`).expect(200);
    gitSync(gitDir, ['update-ref', '-d', 'refs/heads/par/d']);
    expect((await d.post(`${pulls()}/${n}/reopen`).expect(422)).body.message).toBe('source_not_found');
    const pr = PullRequestDetailSchema.parse((await d.get(`${pulls()}/${n}`).expect(200)).body);
    expect(pr).toMatchObject({ state: 'closed', sourceExists: false });
    // the PR ref keeps the commits reachable
    expect(pullRef(n)).toBe(pr.headOid);
  });

  it('strangers get 404 everywhere; ADMIN reads through the system role but cannot write', async () => {
    const stranger = await session(await createUser(t));
    await stranger.get(pulls()).expect(404);
    await stranger.get(`${pulls()}/1`).expect(404);
    await stranger.post(pulls(), { title: 'x', source: 'feature/one', target: 'main' }).expect(404);
    await stranger.patch(`${pulls()}/1`, { title: 'x' }).expect(404);
    await stranger.post(`${pulls()}/1/close`).expect(404);
    const admin = await session(await createUser(t, { role: 'ADMIN' }));
    const view = PullRequestDetailSchema.parse((await admin.get(`${pulls()}/1`).expect(200)).body);
    expect(view.viewer).toMatchObject({ canEdit: false, canClose: false, canReopen: false, canMerge: false, canComment: false, canRequestReviewers: false });
    await admin.post(`${pulls()}/1/close`).expect(403);
  });

  it('PATs: api:read lists, api:write opens; repository:* scopes are not API scopes', async () => {
    const pat = async (scopes: string[]) => (await d.post('/api/v1/auth/tokens', { name: `t-${scopes.join()}`, scopes, expiresInDays: 1 }).expect(201)).body.token as string;
    const read = await pat(['api:read']);
    const write = await pat(['api:write']);
    const repoOnly = await pat(['repository:write']);
    branch('pat/x');
    const http = () => request(t.http);
    await http().get(pulls()).set('Authorization', `Bearer ${read}`).expect(200);
    await http().post(pulls()).set('Authorization', `Bearer ${read}`).send({ title: 'p', source: 'pat/x', target: 'main' }).expect(403);
    await http().post(pulls()).set('Authorization', `Bearer ${repoOnly}`).send({ title: 'p', source: 'pat/x', target: 'main' }).expect(403);
    await http().post(pulls()).set('Authorization', `Bearer ${write}`).send({ title: 'p', source: 'pat/x', target: 'main' }).expect(201);
  });

  it('a write freeze refuses opening and reopening (they write refs); edits and reads go on', async () => {
    branch('freeze/x');
    const freeze = join(t.gitRoot, 'write-freeze');
    writeFileSync(freeze, '');
    try {
      expect((await d.post(pulls(), { title: 'f', source: 'freeze/x', target: 'main' }).expect(503)).body.message).toBe('write_freeze');
      await d.patch(`${pulls()}/1`, { body: 'still fine' }).expect(200);
      await d.get(pulls()).expect(200);
    } finally {
      rmSync(freeze);
    }
  });

  it('an archived repository refuses every pull request write with 403; reads go on', async () => {
    branch('arch/x');
    await o.post(`${base()}/archive`).expect(200);
    try {
      await d.post(pulls(), { title: 'a', source: 'arch/x', target: 'main' }).expect(403);
      await d.patch(`${pulls()}/1`, { title: 'a' }).expect(403);
      await o.patch(`${pulls()}/1`, { title: 'a' }).expect(403);
      await d.post(`${pulls()}/1/close`).expect(403);
      await d.post(`${pulls()}/2/reopen`).expect(403);
      const pr = PullRequestDetailSchema.parse((await o.get(`${pulls()}/1`).expect(200)).body);
      expect(pr.viewer).toMatchObject({ canEdit: false, canClose: false, canReopen: false, canMerge: false, canComment: false, canRequestReviewers: false });
    } finally {
      await o.post(`${base()}/unarchive`).expect(200);
    }
  });
});
