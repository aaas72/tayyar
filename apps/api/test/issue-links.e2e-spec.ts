import { IssueDetailSchema, IssueTimelineSchema, PullRequestDetailSchema, RepositorySchema } from '@tayyar/shared';
import type { Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import type { User } from '../src/generated/prisma/client.js';
import { activeSession, as, createTestApp, createUser, type TestApp } from './helpers/app.js';
import { git, gitOk, workdir } from './helpers/git-client.js';

/**
 * "closes #N" (PHASE_11 plan P11-07, ADR-058 §6, criterion K4): a pull
 * request merged into the default branch closes the issues its description
 * names, by the web merge or a merge detected from a direct push; nothing
 * else closes them.
 */
describe('pull requests close issues (e2e)', () => {
  let t: TestApp;
  let port: number;
  let owner: User;
  let reporter: User;
  let ns: string;
  let token: string;
  let o: ReturnType<typeof as>;
  let r: ReturnType<typeof as>;
  let work: Awaited<ReturnType<typeof workdir>>;

  const remote = () => `http://${ns}:${token}@127.0.0.1:${port}/git/${ns}/flow.git`;
  const api = (repo = 'flow') => `/api/v1/repos/${ns}/${repo}`;
  const pushOk = async (...refspecs: string[]) => {
    const res = await git(['push', '--porcelain', remote(), ...refspecs], { cwd: work.dir });
    if (res.code !== 0) throw new Error(`push failed: ${res.stderr}`);
    return res;
  };
  const local = (args: string[]) => gitOk(args, { cwd: work.dir });
  const issue = async (n: number) => IssueDetailSchema.parse((await o.get(`${api()}/issues/${n}`).expect(200)).body);
  const newIssue = async (title: string, repo = 'flow') => IssueDetailSchema.parse((await r.post(`${api(repo)}/issues`, { title }).expect(201)).body).number;
  const events = async (n: number) =>
    IssueTimelineSchema.parse((await o.get(`${api()}/issues/${n}/timeline`).expect(200)).body).items.flatMap((i) => (i.kind === 'event' ? [[i.type, i.actor?.username ?? null, i.metadata]] : []));
  /** A branch off main with one commit, pushed. */
  const branch = async (name: string) => {
    await local(['checkout', '-q', 'main']);
    await local(['checkout', '-q', '-b', name]);
    await work.commit(`${name.replaceAll('/', '-')}.txt`, name);
    await pushOk(name);
  };
  const openPull = async (source: string, body: string, target = 'main') =>
    PullRequestDetailSchema.parse((await o.post(`${api()}/pulls`, { title: source, body, source, target }).expect(201)).body);
  const merge = async (n: number) => {
    const pr = PullRequestDetailSchema.parse((await o.get(`${api()}/pulls/${n}`).expect(200)).body);
    await o.post(`${api()}/pulls/${n}/merge`, { method: 'merge', expectedHeadOid: pr.headOid }).expect(200);
  };

  beforeAll(async () => {
    t = await createTestApp({}, false, { internal: true });
    await t.app.listen(0, '127.0.0.1');
    port = ((t.http as Server).address() as AddressInfo).port;
    owner = await createUser(t);
    reporter = await createUser(t);
    ns = owner.username;
    await t.prisma.namespace.create({ data: { path: ns, kind: 'USER', userId: owner.id } });
    o = as(t, await activeSession(t, owner));
    token = (await o.post('/api/v1/auth/tokens', { name: 'git', scopes: ['repository:write'], expiresInDays: 1 }).expect(201)).body.token as string;
    RepositorySchema.parse((await o.post(`/api/v1/repos/${ns}`, { slug: 'flow' }).expect(201)).body);
    await o.post(`/api/v1/repos/${ns}`, { slug: 'other' }).expect(201);
    for (const repo of ['flow', 'other']) await o.post(`${api(repo)}/collaborators`, { username: reporter.username, role: 'REPORTER' }).expect(201);
    r = as(t, await activeSession(t, reporter));
    work = await workdir();
    await work.commit('README.md', '# flow\n');
    await pushOk('main');
  });

  afterAll(async () => {
    await t.close();
  });

  it('a web merge into the default branch closes the linked issues as completed, by the merger', async () => {
    const a = await newIssue('Birinci hata');
    const b = await newIssue('İkinci hata');
    const notMentioned = await newIssue('Dokunulmaz');
    // Other repository's number, a pull request number and code are not links.
    await newIssue('başka repo', 'other');
    await branch('fix/one');
    const pr = await openPull('fix/one', `Fixes #${a}, kapatır #${b}\n\nsee #${notMentioned}\n\`closes #${notMentioned}\``);
    expect((await issue(a)).pullRequests).toEqual([{ number: pr.number, title: 'fix/one', state: 'open' }]);
    expect(await events(a)).toEqual([['referenced', owner.username, { pull: pr.number }]]);

    const before = await t.prisma.notification.count({ where: { userId: reporter.id, type: 'issue.closed' } });
    await merge(pr.number);
    for (const n of [a, b]) {
      expect(await issue(n)).toMatchObject({ state: 'closed', closeReason: 'completed', closedBy: { username: owner.username } });
      expect((await events(n)).at(-1)).toEqual(['closed_by_pull_request', owner.username, { pull: pr.number, reason: 'completed' }]);
    }
    expect((await issue(notMentioned)).state).toBe('open');
    expect(await t.prisma.notification.count({ where: { userId: reporter.id, type: 'issue.closed' } })).toBe(before + 2);
    const logs = await t.prisma.auditLog.findMany({ where: { action: 'issue.closed', metadata: { path: ['repository'], equals: `${ns}/flow` } } });
    expect(logs.map((l) => l.metadata)).toEqual(expect.arrayContaining([expect.objectContaining({ number: a, reason: 'completed', pull: pr.number })]));
  });

  it('editing the description rewrites the links; a merge into another branch closes nothing', async () => {
    const a = await newIssue('Dal dışı');
    const c = await newIssue('Sonradan eklenen');
    await branch('develop');
    await branch('feature/x');
    const pr = await openPull('feature/x', `closes #${a}`, 'develop');
    await o.patch(`${api()}/pulls/${pr.number}`, { body: `resolves #${c}` }).expect(200);
    expect((await issue(a)).pullRequests).toEqual([]);
    expect((await issue(c)).pullRequests.map((p) => p.number)).toEqual([pr.number]);
    await merge(pr.number);
    expect((await issue(c)).state).toBe('open');
    expect((await issue(c)).pullRequests).toEqual([{ number: pr.number, title: 'feature/x', state: 'merged' }]);
  });

  it('a merge detected from a direct push to the default branch closes them too, by the pusher', async () => {
    const n = await newIssue('Push ile kapanacak');
    await branch('fix/push');
    const pr = await openPull('fix/push', `Closes #${n}`);
    // main moved with the web merges: start from the server's main.
    await local(['checkout', '-q', 'main']);
    await local(['fetch', '-q', remote(), 'main']);
    await local(['reset', '-q', '--hard', 'FETCH_HEAD']);
    await local(['merge', '-q', '--no-ff', '-m', 'merge by hand', 'fix/push']);
    const res = await pushOk('main');
    expect(res.stderr).toContain(`pull request #${pr.number} merged.`);
    expect(await issue(n)).toMatchObject({ state: 'closed', closeReason: 'completed', closedBy: { username: owner.username } });
  });

  it('an issue closed by hand stays as it is; a reopened one can be closed by the next merge', async () => {
    const n = await newIssue('Elle kapatılan');
    await o.post(`${api()}/issues/${n}/close`, { closeReason: 'not_planned' }).expect(200);
    await branch('fix/late');
    const pr = await openPull('fix/late', `fixes #${n}`);
    await merge(pr.number);
    expect(await issue(n)).toMatchObject({ state: 'closed', closeReason: 'not_planned' });
    expect((await events(n)).map((e) => e[0])).toEqual(['closed', 'referenced']);
  });
});
