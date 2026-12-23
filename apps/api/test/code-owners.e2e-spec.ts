import { PullCodeOwnersSchema, PullRequestDetailSchema, RepositorySchema, WebCommitResponseSchema, type CodeOwnersFile } from '@tayyar/shared';
import type { User } from '../src/generated/prisma/client.js';
import { activeSession, as, createTestApp, createUser, type TestApp } from './helpers/app.js';

type Session = ReturnType<typeof as>;
type Change = { op: 'put'; path: string; encoding: 'utf8'; content: string } | { op: 'delete'; path: string };

/**
 * CODEOWNERS (PHASE_21 plan P21-03..05; ADR-073; criteria T2–T5, T8): the
 * file on the target branch, owners asked to review on open, ready and
 * push, the required code owner approval, and who may read it all.
 */
describe('code owners (e2e)', { timeout: 60_000 }, () => {
  let t: TestApp;
  let repo: string;
  let owner: User;
  let odeme: User;
  let css: User;
  let author: User;
  let reporter: User;
  let stranger: User;
  const s = {} as Record<'o' | 'odeme' | 'css' | 'author' | 'reporter' | 'x', Session>;
  let branchCount = 0;

  const api = () => `/api/v1/repos/${repo}`;
  const put = (path: string, content: string): Change => ({ op: 'put', path, encoding: 'utf8', content });
  const head = async (branch: string) => (await s.o.get(`${api()}/branches`).expect(200)).body.branches.find((b: { name: string }) => b.name === branch)?.commit.oid as string | undefined;
  const commit = async (who: Session, branch: string, changes: Change[]) => {
    const res = await who.post(`${api()}/commits`, { branch, baseOid: (await head(branch)) ?? null, message: 'değişiklik', changes, target: { kind: 'direct' } });
    if (res.status !== 201) throw new Error(`commit ${res.status}: ${JSON.stringify(res.body)}`);
    return WebCommitResponseSchema.parse(res.body).commit;
  };
  /** A branch from main with these changes, and a pull request from it. */
  const pull = async (who: Session, changes: Change[], extra: Record<string, unknown> = {}) => {
    const branch = `konu-${++branchCount}`;
    await s.o.post(`${api()}/branches`, { name: branch, from: 'main' }).expect(201);
    await commit(s.o, branch, changes);
    const res = await who.post(`${api()}/pulls`, { title: `PR ${branch}`, source: branch, target: 'main', ...extra });
    if (res.status !== 201) throw new Error(`pull ${res.status}: ${JSON.stringify(res.body)}`);
    return { branch, ...PullRequestDetailSchema.parse(res.body) };
  };
  const reviewers = async (n: number) => (await s.o.get(`${api()}/pulls/${n}`).expect(200)).body.reviewers as Array<{ user: { username: string }; codeOwner: boolean; requestedBy: { username: string } | null }>;
  const approve = async (who: Session, n: number) => {
    const detail = PullRequestDetailSchema.parse((await who.get(`${api()}/pulls/${n}`).expect(200)).body);
    await who.post(`${api()}/pulls/${n}/reviews`, { action: 'approve', body: '', expectedHeadOid: detail.headOid, comments: [] }).expect(201);
  };
  const merge = async (n: number, status: number) => {
    const detail = PullRequestDetailSchema.parse((await s.o.get(`${api()}/pulls/${n}`).expect(200)).body);
    return s.o.post(`${api()}/pulls/${n}/merge`, { method: 'merge', expectedHeadOid: detail.headOid }).expect(status);
  };

  beforeAll(async () => {
    t = await createTestApp({ SCHEDULER_ENABLED: false });
    owner = await createUser(t);
    [odeme, css, author, reporter, stranger] = await Promise.all([createUser(t), createUser(t), createUser(t), createUser(t), createUser(t)]);
    await t.prisma.namespace.create({ data: { path: owner.username, kind: 'USER', userId: owner.id } });
    s.o = as(t, await activeSession(t, owner));
    s.odeme = as(t, await activeSession(t, odeme));
    s.css = as(t, await activeSession(t, css));
    s.author = as(t, await activeSession(t, author));
    s.reporter = as(t, await activeSession(t, reporter));
    s.x = as(t, await activeSession(t, stranger));
    repo = `${owner.username}/${RepositorySchema.parse((await s.o.post(`/api/v1/repos/${owner.username}`, { slug: 'sahipler' }).expect(201)).body).slug}`;
    for (const [u, role] of [
      [odeme, 'DEVELOPER'],
      [css, 'DEVELOPER'],
      [author, 'DEVELOPER'],
      [reporter, 'REPORTER'],
    ] as const) {
      await s.o.post(`${api()}/collaborators`, { username: u.username, role }).expect(201);
    }
    await commit(s.o, 'main', [
      put(
        '.tayyar/CODEOWNERS',
        [
          '# Kod sahipleri',
          `/src/odeme/ @${odeme.username}`,
          `*.css @${css.username.toUpperCase()}`,
          `/docs/ @${reporter.username} @${stranger.username} @yok-boyle-biri`,
          '!gizli @nobody',
          `/src/ortak/ @${author.username}`,
          '/sahipsiz/',
        ].join('\n'),
      ),
      put('CODEOWNERS', `* @${stranger.username}\n`),
      put('src/odeme/sepet.ts', 'export const sepet = 1;\n'),
      put('README.md', 'Okubeni\n'),
    ]);
  });

  afterAll(async () => {
    await t.close();
  });

  it('the file view check: first file found, problems with line numbers, owners who cannot review (T7, T8)', async () => {
    const res = (await s.author.get(`${api()}/code-owners?ref=main`).expect(200)).body as CodeOwnersFile;
    expect(res.path).toBe('.tayyar/CODEOWNERS');
    expect(res.problems).toEqual([
      { line: 4, kind: 'unknown_owner', value: `@${reporter.username}` },
      { line: 4, kind: 'unknown_owner', value: `@${stranger.username}` },
      { line: 4, kind: 'unknown_owner', value: '@yok-boyle-biri' },
      { line: 5, kind: 'invalid_pattern', value: '!gizli' },
    ]);
    await s.x.get(`${api()}/code-owners?ref=main`).expect(404);
    await s.author.get(`${api()}/code-owners?ref=yok`).expect(404);
    await s.author.get(`${api()}/code-owners?ref=..%2Fx`).expect(400);
  });

  it('opening a pull request asks the owners of its files, not the author or those who cannot review (T2)', async () => {
    const pr = await pull(s.author, [put('src/odeme/sepet.ts', 'export const sepet = 2;\n'), put('web/site.css', 'a{}\n'), put('docs/x.md', 'x\n'), put('src/ortak/a.ts', 'a\n')]);
    const list = await reviewers(pr.number);
    expect(list.every((r) => r.codeOwner)).toBe(true);
    expect(list.map((r) => r.user.username).sort((a, b) => a.localeCompare(b))).toEqual([odeme.username, css.username].sort((a, b) => a.localeCompare(b)));
    expect(list[0]!.requestedBy?.username).toBe(author.username);
    const timeline = (await s.o.get(`${api()}/pulls/${pr.number}/timeline`).expect(200)).body.items as Array<{ type?: string; actor: unknown; metadata?: { reviewers: string[] } }>;
    const event = timeline.find((i) => i.type === 'code_owners_requested')!;
    expect(event.actor).toBeNull();
    expect([...event.metadata!.reviewers].sort()).toEqual([odeme.username, css.username].sort());
    const notified = await t.prisma.notification.findMany({ where: { pullRequestId: { not: null }, type: 'pull_request.review_requested', userId: { in: [odeme.id, css.id, reporter.id, stranger.id] } } });
    expect(new Set(notified.map((n) => n.userId))).toEqual(new Set([odeme.id, css.id]));
    const audit = await t.prisma.auditLog.findFirstOrThrow({ where: { action: 'pull_request.code_owners_requested', actorId: author.id } });
    expect(audit.metadata).toMatchObject({ repository: repo, number: pr.number });
    expect(JSON.stringify(audit.metadata)).not.toContain('CODEOWNERS');

    // the files and their owners, as the files tab shows them
    const owners = PullCodeOwnersSchema.parse((await s.reporter.get(`${api()}/pulls/${pr.number}/code-owners`).expect(200)).body);
    expect(owners.source?.path).toBe('.tayyar/CODEOWNERS');
    expect(owners.files.find((f) => f.path === 'web/site.css')?.owners).toEqual([{ username: css.username, approved: false }]);
    expect(owners.files.find((f) => f.path === 'docs/x.md')?.owners).toEqual([]);
    expect(owners.files.find((f) => f.path === 'src/ortak/a.ts')?.owners).toEqual([]); // the author
    await s.x.get(`${api()}/pulls/${pr.number}/code-owners`).expect(404);
  });

  it('a draft asks nobody until it is ready; a push asks the owners of new files, once (T2)', async () => {
    const pr = await pull(s.author, [put('src/odeme/sepet.ts', 'export const sepet = 3;\n')], { draft: true });
    expect(await reviewers(pr.number)).toEqual([]);
    await s.author.patch(`${api()}/pulls/${pr.number}`, { draft: false }).expect(200);
    expect((await reviewers(pr.number)).map((r) => r.user.username)).toEqual([odeme.username]);

    // removed by hand, then a push that touches only its files again: asked again (GitHub does the same)
    await s.author.put(`${api()}/pulls/${pr.number}/reviewers`, { usernames: [], required: [] }).expect(200);
    await commit(s.author, pr.branch, [put('web/yeni.css', 'b{}\n')]);
    expect((await reviewers(pr.number)).map((r) => r.user.username).sort()).toEqual([odeme.username, css.username].sort());
    await commit(s.author, pr.branch, [put('web/yeni.css', 'c{}\n')]);
    expect(await reviewers(pr.number)).toHaveLength(2);
    const events = (await s.o.get(`${api()}/pulls/${pr.number}/timeline`).expect(200)).body.items.filter((i: { type?: string }) => i.type === 'code_owners_requested');
    expect(events).toHaveLength(2);
  });

  it('with the rule on, each file needs one of its owners; stale approvals do not count (T3)', async () => {
    const pr = await pull(s.author, [put('src/odeme/sepet.ts', 'export const sepet = 4;\n'), put('web/a.css', 'a{}\n'), put('web/b.css', 'b{}\n')]);
    const rule = (await s.o.post(`${api()}/branch-protections`, { pattern: 'main', requirePullRequest: false, requiredApprovals: 0, requireCodeOwnerReview: true }).expect(201)).body as { id: string; requireCodeOwnerReview: boolean };
    expect(rule.requireCodeOwnerReview).toBe(true);
    const ruleAudit = await t.prisma.auditLog.findFirstOrThrow({ where: { action: 'branch_protection.created', actorId: owner.id }, orderBy: { occurredAt: 'desc' } });
    expect(JSON.stringify(ruleAudit.metadata)).toContain('requireCodeOwnerReview');

    let res = await merge(pr.number, 409);
    expect(res.body.message).toBe('merge_blocked');
    expect(res.body.reasons).toEqual(['code_owners']);
    expect(res.body.requirements.codeOwners.pending).toEqual(
      expect.arrayContaining([
        { owners: [odeme.username], files: 1, sample: ['src/odeme/sepet.ts'] },
        { owners: [css.username], files: 2, sample: ['web/a.css', 'web/b.css'] },
      ]),
    );
    await approve(s.odeme, pr.number);
    res = await merge(pr.number, 409);
    expect(res.body.requirements.codeOwners.pending).toEqual([{ owners: [css.username], files: 2, sample: ['web/a.css', 'web/b.css'] }]);
    await approve(s.css, pr.number);
    expect(PullCodeOwnersSchema.parse((await s.o.get(`${api()}/pulls/${pr.number}/code-owners`).expect(200)).body).files.find((f) => f.path === 'web/a.css')?.owners).toEqual([{ username: css.username, approved: true }]);

    // a new commit dismisses the approvals (default rule): owners again
    await commit(s.author, pr.branch, [put('web/a.css', 'a{color:red}\n')]);
    expect((await merge(pr.number, 409)).body.requirements.codeOwners.pending).toHaveLength(2);
    await approve(s.odeme, pr.number);
    await approve(s.css, pr.number);
    await merge(pr.number, 200);
  });

  it('the author as the only owner needs no owner approval; files without owners need none (T5)', async () => {
    const pr = await pull(s.author, [put('src/ortak/b.ts', 'b\n'), put('docs/y.md', 'y\n'), put('sahipsiz/z.txt', 'z\n')]);
    const detail = PullRequestDetailSchema.parse((await s.o.get(`${api()}/pulls/${pr.number}`).expect(200)).body);
    expect(detail.mergeability?.requirements.codeOwners).toEqual({ pending: [], unavailable: null });
    await merge(pr.number, 200);
  });

  it('a pull request cannot loosen the rule by changing CODEOWNERS: the target branch decides (T4)', async () => {
    const pr = await pull(s.author, [put('.tayyar/CODEOWNERS', '* @' + author.username + '\n'), put('src/odeme/sepet.ts', 'export const sepet = 5;\n')]);
    const res = await merge(pr.number, 409);
    expect(res.body.requirements.codeOwners.pending).toEqual(expect.arrayContaining([{ owners: [odeme.username], files: 1, sample: ['src/odeme/sepet.ts'] }]));
    // its own CODEOWNERS change is owned by nobody in the target's file (no rule matches .tayyar/)
    expect(PullCodeOwnersSchema.parse((await s.o.get(`${api()}/pulls/${pr.number}/code-owners`).expect(200)).body).files.find((f) => f.path === '.tayyar/CODEOWNERS')?.owners).toEqual([]);
  });

  it('a file over the limit is ignored as a whole and said so', async () => {
    await s.o.post(`${api()}/branches`, { name: 'buyuk', from: 'main' }).expect(201);
    await commit(s.o, 'buyuk', [put('.tayyar/CODEOWNERS', `* @${odeme.username}\n${'# dolgu\n'.repeat(9_000)}`)]);
    expect((await s.o.get(`${api()}/code-owners?ref=buyuk`).expect(200)).body).toEqual({ ref: 'buyuk', path: '.tayyar/CODEOWNERS', problems: [{ line: null, kind: 'too_large', value: null }] });
  });
});
