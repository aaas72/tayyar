import { ApplySuggestionsResponseSchema, PullRequestDetailSchema, PullThreadListSchema, PullTimelineSchema, RepositorySchema, WebCommitResponseSchema, type PullThread } from '@tayyar/shared';
import type { User } from '../src/generated/prisma/client.js';
import { RepoStorage } from '../src/modules/git/repo-storage.js';
import { activeSession, as, createTestApp, createUser, type TestApp } from './helpers/app.js';
import { gitOk } from './helpers/git-client.js';

type Session = ReturnType<typeof as>;

const AWS_ID = ['AK', 'IA', 'QW3ERT7YUI2OP4AS'].join('');
const suggest = (...lines: string[]) => ['```suggestion', ...lines, '```'].join('\n');

/**
 * Code suggestions (PHASE_20 plan P20-03, P20-05; ADR-072; criteria K3–K8):
 * line ranges, suggestion states, applying one and many to the source
 * branch, outdated suggestions, permissions, protection and secret scanning.
 */
describe('code suggestions (e2e)', { timeout: 60_000 }, () => {
  let t: TestApp;
  let repo: string;
  let repositoryId: string;
  let owner: User;
  let dev: User;
  let reporter: User;
  let o: Session;
  let d: Session;
  let r: Session;
  let x: Session;
  let number: number;

  const MAIN = Array.from({ length: 40 }, (_, i) => `satır ${i + 1}`);
  // lines 2–9 and 35 changed: two hunks on the new side, 1–12 and 32–38
  const TOPIC = MAIN.map((l, i) => ((i >= 1 && i <= 8) || i === 34 ? `yeni ${i + 1}` : l));
  const text = (lines: string[]) => `${lines.join('\n')}\n`;
  const api = () => `/api/v1/repos/${repo}`;

  const webCommit = async (s: Session, branch: string, base: string | null, content: string) => {
    const res = await s.post(`${api()}/commits`, { branch, baseOid: base, message: 'kod', changes: [{ op: 'put', path: 'kod.txt', encoding: 'utf8', content }], target: { kind: 'direct' } });
    if (res.status !== 201) throw new Error(`commit ${res.status}: ${JSON.stringify(res.body)}`);
    return WebCommitResponseSchema.parse(res.body).commit;
  };
  const detail = async () => PullRequestDetailSchema.parse((await d.get(`${api()}/pulls/${number}`).expect(200)).body);
  const threads = async (s: Session = d) => PullThreadListSchema.parse((await s.get(`${api()}/pulls/${number}/threads`).expect(200)).body).threads;
  const thread = (list: PullThread[], body: string) => list.find((th) => th.comments[0]!.body.includes(body))!;
  const gitDir = () => t.app.get(RepoStorage).pathFor(repositoryId);
  const fileAt = (oid: string) => gitOk(['show', `${oid}:kod.txt`], { cwd: gitDir() });
  const apply = (s: Session, comments: string[], extra: Record<string, unknown> = {}) => s.post(`${api()}/pulls/${number}/suggestions/apply`, { comments, ...extra });
  const review = async (comments: Array<Record<string, unknown>>) => {
    const res = await o.post(`${api()}/pulls/${number}/reviews`, { action: 'comment', body: '', expectedHeadOid: (await detail()).headOid, comments });
    if (res.status !== 201) throw new Error(`review ${res.status}: ${JSON.stringify(res.body)}`);
  };

  beforeAll(async () => {
    t = await createTestApp({ SCHEDULER_ENABLED: false });
    owner = await createUser(t);
    [dev, reporter] = await Promise.all([createUser(t), createUser(t)]);
    const stranger = await createUser(t);
    await t.prisma.namespace.create({ data: { path: owner.username, kind: 'USER', userId: owner.id } });
    o = as(t, await activeSession(t, owner));
    d = as(t, await activeSession(t, dev));
    r = as(t, await activeSession(t, reporter));
    x = as(t, await activeSession(t, stranger));
    const created = RepositorySchema.parse((await o.post(`/api/v1/repos/${owner.username}`, { slug: 'oneri' }).expect(201)).body);
    repo = `${owner.username}/${created.slug}`;
    repositoryId = created.id;
    await o.post(`${api()}/collaborators`, { username: dev.username, role: 'DEVELOPER' }).expect(201);
    await o.post(`${api()}/collaborators`, { username: reporter.username, role: 'REPORTER' }).expect(201);
    const main = await webCommit(o, 'main', null, text(MAIN));
    await o.post(`${api()}/branches`, { name: 'ozellik', from: 'main' }).expect(201);
    await webCommit(d, 'ozellik', main, text(TOPIC));
    number = PullRequestDetailSchema.parse((await d.post(`${api()}/pulls`, { title: 'Özellik', source: 'ozellik', target: 'main' }).expect(201)).body).number;
  });

  afterAll(async () => {
    await t.close();
  });

  it('line ranges: both ends in one hunk of one side, at most 50 lines (K1)', async () => {
    const head = (await detail()).headOid;
    const post = (c: Record<string, unknown>) => o.post(`${api()}/pulls/${number}/reviews`, { action: 'comment', body: '', expectedHeadOid: head, comments: [{ path: 'kod.txt', side: 'new', body: 'aralık', ...c }] });
    expect((await post({ startLine: 10, line: 33 }).expect(422)).body.message).toBe('line_range_not_in_diff');
    expect((await post({ startLine: 11, line: 13 }).expect(422)).body.message).toBe('line_not_in_diff');
    await post({ startLine: 5, line: 5 }).expect(400);
    await post({ startLine: 7, line: 5 }).expect(400);
    await post({ startLine: 1, line: 51 }).expect(400);
    await review([
      { path: 'kod.txt', side: 'new', line: 3, body: `Yazım:\n${suggest('YENİ 3')}` },
      { path: 'kod.txt', side: 'new', startLine: 5, line: 7, body: `Birleştir:\n${suggest('yeni 5-7 bir', 'yeni 5-7 iki')}` },
      { path: 'kod.txt', side: 'new', line: 9, body: suggest('DOKUZ') },
      { path: 'kod.txt', side: 'new', line: 11, body: `${suggest('a')}\n${suggest('b')}` },
      { path: 'kod.txt', side: 'old', line: 2, body: suggest('eski') },
      { path: 'kod.txt', side: 'new', line: 35, body: 'öneri yok, `kod` var' },
    ]);
    const list = await threads();
    const range = thread(list, 'Birleştir');
    expect(range).toMatchObject({ originalStartLine: 5, originalLine: 7, startLine: 5, line: 7, outdated: false });
    // the whole range and up to 3 lines before it
    expect(range.diffHunk.split('\n').filter((l) => l.startsWith('+')).slice(-3)).toEqual(['+yeni 5', '+yeni 6', '+yeni 7']);
    expect(thread(list, 'Yazım')).toMatchObject({ originalStartLine: null, startLine: null, line: 3 });
  });

  it('suggestion states and who may apply (K5)', async () => {
    const byDev = await threads(d);
    const state = (list: PullThread[], body: string) => thread(list, body).comments[0]!.suggestion;
    expect(state(byDev, 'Yazım')).toEqual({ state: 'open', applied: null, viewer: { canApply: true } });
    expect(state(byDev, 'DOKUZ')?.state).toBe('open');
    expect(state(byDev, `${suggest('a')}`)?.state).toBe('many');
    expect(state(byDev, 'eski')).toEqual({ state: 'old_side', applied: null, viewer: { canApply: false } });
    expect(state(byDev, 'öneri yok')).toBeNull();
    // a REPORTER reads it but cannot apply
    expect(state(await threads(r), 'Yazım')).toEqual({ state: 'open', applied: null, viewer: { canApply: false } });
    const id = thread(byDev, 'Yazım').comments[0]!.id;
    const head = (await detail()).headOid;
    expect((await apply(r, [id], { expectedHeadOid: head }).expect(403)).body.message).toBe('insufficient_permission');
    await apply(x, [id], { expectedHeadOid: head }).expect(404);
    expect((await apply(d, [id], { expectedHeadOid: '0'.repeat(40) }).expect(409)).body.message).toBe('head_moved');
    expect((await apply(d, [thread(byDev, `${suggest('a')}`).comments[0]!.id], { expectedHeadOid: head }).expect(422)).body.message).toBe('suggestion_many');
    expect((await apply(d, [thread(byDev, 'eski').comments[0]!.id], { expectedHeadOid: head }).expect(422)).body.message).toBe('suggestion_old_side');
    expect((await apply(d, [thread(byDev, 'öneri yok').comments[0]!.id], { expectedHeadOid: head }).expect(422)).body.message).toBe('suggestion_missing');
    await apply(d, [id, id], { expectedHeadOid: head }).expect(400);
    await apply(d, ['00000000-0000-7000-8000-000000000000'], { expectedHeadOid: head }).expect(404);
  });

  it('applying one: a commit on the source branch by the one applying, the reviewer as co-author; thread resolved; once only (K3, K6, K8)', async () => {
    const id = thread(await threads(), 'Yazım').comments[0]!.id;
    const before = (await detail()).headOid;
    const res = ApplySuggestionsResponseSchema.parse((await apply(d, [id], { expectedHeadOid: before }).expect(201)).body);
    expect(res.applied).toBe(1);
    const after = await detail();
    expect(after.headOid).toBe(res.commit);
    const lines = (await fileAt(res.commit)).split('\n');
    expect(lines[2]).toBe('YENİ 3');
    expect(lines.length).toBe(40);
    expect(await gitOk(['log', '-1', '--format=%an <%ae>%n%P%n%B', res.commit], { cwd: gitDir() })).toBe(
      `${dev.displayName} <${dev.email}>\n${before}\nÖneri uygulandı\n\nCo-authored-by: ${owner.displayName} <${owner.email}>`,
    );
    const th = thread(await threads(), 'Yazım');
    expect(th.resolved).toBe(true);
    expect(th.resolvedBy?.username).toBe(dev.username);
    expect(th.comments[0]!.suggestion).toMatchObject({ state: 'applied', applied: { commit: res.commit, by: { username: dev.username } }, viewer: { canApply: false } });
    expect((await apply(d, [id], { expectedHeadOid: res.commit }).expect(409)).body.message).toBe('suggestion_applied');
    // timeline event and audit, no content
    const timeline = PullTimelineSchema.parse((await d.get(`${api()}/pulls/${number}/timeline`).expect(200)).body);
    expect(JSON.stringify(timeline)).toContain('suggestions_applied');
    const audit = await t.prisma.auditLog.findFirstOrThrow({ where: { action: 'pull_request.suggestions_applied', actorId: dev.id } });
    expect(audit.metadata).toMatchObject({ repository: repo, number, commit: res.commit, count: 1, paths: ['kod.txt'] });
    expect(JSON.stringify(audit.metadata)).not.toContain('YENİ');
  });

  it('a pushed change: shifted lines still apply, changed lines are outdated; many in one commit (K4, K7)', async () => {
    // one line added on top, line 9 changed
    const head = (await detail()).headOid;
    const current = (await fileAt(head)).split('\n');
    const pushed = ['en üst', ...current.map((l, i) => (i === 8 ? 'dokuz değişti' : l))];
    const moved = await webCommit(d, 'ozellik', head, text(pushed));
    const list = await threads();
    expect(thread(list, 'Birleştir')).toMatchObject({ startLine: 6, line: 8, outdated: false });
    expect(thread(list, 'DOKUZ')).toMatchObject({ line: null, outdated: true });
    expect(thread(list, 'DOKUZ').comments[0]!.suggestion?.state).toBe('outdated');

    // the applied suggestion changed its own line: that thread is outdated now, a reply there too
    const yazim = thread(list, 'Yazım');
    expect(yazim.outdated).toBe(true);
    await o.post(`${api()}/pulls/${number}/threads/${yazim.id}/replies`, { body: suggest('YENİ 3 son hâli') }).expect(201);
    expect(thread(await threads(), 'Yazım').comments.at(-1)!.suggestion?.state).toBe('outdated');
    // a reply suggests on its thread's line (35, now 36)
    const plain = thread(list, 'öneri yok');
    await o.post(`${api()}/pulls/${number}/threads/${plain.id}/replies`, { body: suggest('otuz beş') }).expect(201);
    const reply = thread(await threads(), 'öneri yok').comments.at(-1)!;
    expect(reply.suggestion?.state).toBe('open');

    const ids = [thread(list, 'Birleştir').comments[0]!.id, thread(list, 'DOKUZ').comments[0]!.id];
    const refused = await apply(o, ids, { expectedHeadOid: moved }).expect(409);
    expect(refused.body).toMatchObject({ message: 'suggestion_outdated', comments: [ids[1]] });
    expect((await detail()).headOid).toBe(moved);

    const res = ApplySuggestionsResponseSchema.parse((await apply(o, [ids[0]!, reply.id], { expectedHeadOid: moved, message: 'İnceleme önerileri' }).expect(201)).body);
    expect(res.applied).toBe(2);
    const lines = (await fileAt(res.commit)).split('\n');
    expect(lines.slice(0, 8)).toEqual(['en üst', 'satır 1', 'yeni 2', 'YENİ 3', 'yeni 4', 'yeni 5-7 bir', 'yeni 5-7 iki', 'yeni 8']);
    // line 35: one up for the top line, one down for the range of three that became two
    expect(lines[34]).toBe('otuz beş');
    expect(lines.length).toBe(40);
    // the owner wrote both suggestions: no co-author line
    expect(await gitOk(['log', '-1', '--format=%an%n%B', res.commit], { cwd: gitDir() })).toBe(`${owner.displayName}\nİnceleme önerileri`);
  });

  it('overlapping suggestions are refused; branch protection and secret scanning apply (K5)', async () => {
    await review([
      { path: 'kod.txt', side: 'new', startLine: 33, line: 34, body: suggest('üst üste 1') },
      { path: 'kod.txt', side: 'new', line: 34, body: suggest('üst üste 2') },
      { path: 'kod.txt', side: 'new', line: 37, body: suggest(`const id = "${AWS_ID}";`) },
      { path: 'kod.txt', side: 'new', line: 38, body: suggest('korunan dal') },
    ]);
    const list = await threads();
    const head = (await detail()).headOid;
    const overlap = [thread(list, 'üst üste 1').comments[0]!.id, thread(list, 'üst üste 2').comments[0]!.id];
    expect((await apply(o, overlap, { expectedHeadOid: head }).expect(422)).body).toMatchObject({ message: 'suggestions_overlap', path: 'kod.txt' });

    const secret = await apply(o, [thread(list, 'const id').comments[0]!.id], { expectedHeadOid: head }).expect(422);
    expect(secret.body.message).toBe('secret_detected');
    expect(JSON.stringify(secret.body)).not.toContain(AWS_ID);

    // a rule on the source branch: DEVELOPERs may not push to it directly
    const rule = (await o.post(`${api()}/branch-protections`, { pattern: 'ozellik', requirePullRequest: false, requiredApprovals: 0, pushMinRole: 'MAINTAINER' }).expect(201)).body as { id: string };
    const korunan = thread(list, 'korunan dal').comments[0]!.id;
    expect((await apply(d, [korunan], { expectedHeadOid: head }).expect(403)).body.message).toBe('branch_protected');
    await o.delete(`${api()}/branch-protections/${rule.id}`).expect(204);
    expect((await detail()).headOid).toBe(head);
  });

  it('closed pull request: suggestions show closed and cannot be applied', async () => {
    await d.post(`${api()}/pulls/${number}/close`, {}).expect(200);
    const list = await threads();
    const korunan = thread(list, 'korunan dal').comments[0]!;
    expect(korunan.suggestion).toEqual({ state: 'closed', applied: null, viewer: { canApply: false } });
    expect((await apply(d, [korunan.id], { expectedHeadOid: (await detail()).headOid }).expect(409)).body.message).toBe('pull_request_not_open');
  });
});
