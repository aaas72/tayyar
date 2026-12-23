import { isQueryCanceled } from '../src/modules/code-search/code-search.service.js';
import { CodeSearchResponseSchema, CodeSearchStatusSchema, RepoPathsResponseSchema, RepositorySchema, WebCommitResponseSchema, type CodeSearchResponse } from '@tayyar/shared';
import type { Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import type { User } from '../src/generated/prisma/client.js';
import { CodeIndexJobs } from '../src/modules/code-search/code-index.jobs.js';
import { activeSession, as, createTestApp, createUser, type TestApp } from './helpers/app.js';
import { git, gitOk, workdir } from './helpers/git-client.js';

type Session = ReturnType<typeof as>;
type Change = { op: 'put'; path: string; encoding: 'utf8' | 'base64'; content: string } | { op: 'delete'; path: string };

/**
 * Code search (PHASE_17 plan P17-04 – P17-06; ADR-068; criteria S1–S8, S10):
 * content written through web commits and real pushes, the index queue run
 * by hand, searches through the HTTP API with different users.
 */
// git pushes and indexing: slower next to the other files
describe('code search (e2e)', { timeout: 60_000 }, () => {
  let t: TestApp;
  let port: number;
  let jobs: CodeIndexJobs;
  let owner: User;
  let other: User;
  let o: Session;
  let x: Session;
  let admin: Session;
  let auditor: Session;
  let ns: string;
  let otherNs: string;
  let project: string;
  /** unique per run: the test database is shared by every e2e file */
  const word = `kelime${Date.now().toString(36)}`;
  const heads = new Map<string, string | null>();

  const commit = async (s: Session, repo: string, changes: Change[], branch = 'main') => {
    const res = await s.post(`/api/v1/repos/${repo}/commits`, { branch, baseOid: heads.get(`${repo}:${branch}`) ?? null, message: 'e2e', changes, target: { kind: 'direct' } });
    if (res.status !== 201) throw new Error(`commit ${res.status}: ${JSON.stringify(res.body)}`);
    const body = WebCommitResponseSchema.parse(res.body);
    heads.set(`${repo}:${branch}`, body.commit);
    return body.commit;
  };
  const put = (path: string, content: string): Change => ({ op: 'put', path, encoding: 'utf8', content });
  const createRepo = async (s: Session, namespace: string, slug: string) => RepositorySchema.parse((await s.post(`/api/v1/repos/${namespace}`, { slug }).expect(201)).body);

  /** runs the queue until none of `ids` waits (other files' repositories may fail: their disk is elsewhere) */
  const index = async (...ids: string[]) => {
    const end = Date.now() + 20_000;
    while (Date.now() < end) {
      await jobs.indexNow(10_000);
      const waiting = await t.prisma.codeSearchRepo.count({ where: { repositoryId: { in: ids }, state: { in: ['QUEUED', 'RUNNING'] } } });
      if (waiting === 0) return;
      // a repository still leased by another pass: wait for it
      await new Promise((r) => setTimeout(r, 200));
    }
    throw new Error('index did not settle');
  };
  const search = async (s: Session, q: string, page = 1, expectStatus = 200): Promise<CodeSearchResponse> => {
    const res = await s.get(`/api/v1/search/code?q=${encodeURIComponent(q)}&page=${page}`).expect(expectStatus);
    return CodeSearchResponseSchema.parse(res.body);
  };
  const inRepo = async (s: Session, repo: string, q: string, expectStatus = 200): Promise<CodeSearchResponse> => {
    const res = await s.get(`/api/v1/repos/${repo}/search/code?q=${encodeURIComponent(q)}`).expect(expectStatus);
    return (expectStatus === 200 ? CodeSearchResponseSchema.parse(res.body) : res.body) as CodeSearchResponse;
  };
  const paths = (r: CodeSearchResponse) => r.files.map((f) => `${f.repository.namespace}/${f.repository.slug}:${f.path}`).sort();

  let site: string;
  let siteId: string;
  let api: string;
  let apiId: string;
  let secret: string;
  let secretId: string;

  beforeAll(async () => {
    t = await createTestApp({ SCHEDULER_ENABLED: false, CODE_SEARCH_ENABLED: true, CODE_SEARCH_MAX_FILE_BYTES: 2048, CODE_SEARCH_MAX_REPO_FILES: 10 }, false, { internal: true });
    await t.app.listen(0, '127.0.0.1');
    port = ((t.http as Server).address() as AddressInfo).port;
    jobs = t.app.get(CodeIndexJobs);

    owner = await createUser(t);
    other = await createUser(t);
    ns = owner.username;
    otherNs = other.username;
    await t.prisma.namespace.create({ data: { path: ns, kind: 'USER', userId: owner.id } });
    await t.prisma.namespace.create({ data: { path: otherNs, kind: 'USER', userId: other.id } });
    o = as(t, await activeSession(t, owner));
    x = as(t, await activeSession(t, other));
    const pm = await createUser(t, { role: 'ADMIN' });
    const p = as(t, await activeSession(t, pm));
    admin = as(t, await activeSession(t, await createUser(t, { role: 'ADMIN' })));
    auditor = as(t, await activeSession(t, await createUser(t, { role: 'AUDITOR' })));

    // the owner's site, a project repository the owner belongs to, and another user's repository
    site = `${ns}/site`;
    siteId = (await createRepo(o, ns, 'site')).id;
    await commit(o, site, [
      put('src/hooks/useAuth.ts', `import { api } from "./api";\n\nexport function useAuth() {\n  return api("${word}");\n}\n`),
      put('README.md', `# Site\n\nArama: ${word} burada.\n`),
      put('src/special.txt', `oran 100% tamam\noran 1000 değil\na_b alt çizgi\naxb değil\nyol C:\\temp\\${word}\n'; DROP TABLE users; --\n`),
    ]);
    project = `arama-${Date.now().toString(36)}`;
    await p.post('/api/v1/projects', { slug: project, name: 'Arama' }).expect(201);
    await p.post(`/api/v1/projects/${project}/members`, { username: owner.username, role: 'DEVELOPER' }).expect(201);
    api = `${project}/api`;
    apiId = (await createRepo(p, project, 'api')).id;
    heads.set(`${api}:main`, null);
    await commit(p, api, [put('server/main.go', `package main\n\n// ${word} servis\nfunc main() {}\n`)]);
    secret = `${otherNs}/gizli`;
    secretId = (await createRepo(x, otherNs, 'gizli')).id;
    await commit(x, secret, [put('notes.md', `${word} başka birinin reposunda\n`)]);
    await index(siteId, apiId, secretId);
  });

  afterAll(async () => {
    await t.close();
  });

  it('S1: finds the file, the line and the match, in a repository and across repositories', async () => {
    const r = await inRepo(o, site, word);
    expect(paths(r)).toEqual([`${site}:README.md`, `${site}:src/hooks/useAuth.ts`, `${site}:src/special.txt`]);
    const hook = r.files.find((f) => f.path === 'src/hooks/useAuth.ts')!;
    expect(hook.repository).toEqual({ namespace: ns, slug: 'site', defaultBranch: 'main' });
    expect(hook.language).toBe('typescript');
    const lines = hook.groups.flatMap((g) => g.lines);
    expect(lines.map((l) => l.number)).toEqual([3, 4, 5]);
    const hit = lines.find((l) => l.number === 4)!;
    expect(hit.text.slice(hit.ranges[0]![0], hit.ranges[0]![1])).toBe(word);

    const all = await search(o, word);
    expect(paths(all)).toEqual([`${api}:server/main.go`, `${site}:README.md`, `${site}:src/hooks/useAuth.ts`, `${site}:src/special.txt`]);
    expect(all.facets.repositories).toEqual([
      { namespace: ns, slug: 'site', count: 3 },
      { namespace: project, slug: 'api', count: 1 },
    ]);
    expect(all.facets.languages.map((l) => l.id).sort()).toEqual(['go', 'markdown', 'text', 'typescript']);
    // a path that holds the term comes first
    expect((await inRepo(o, site, 'useAuth')).files[0]!.path).toBe('src/hooks/useAuth.ts');
  });

  it('S2: only memberships globally, repository.read in a repository; changes apply at once', async () => {
    expect(paths(await search(x, word))).toEqual([`${secret}:notes.md`]);
    await inRepo(x, site, word, 404);
    // ADMIN and AUDITOR read every repository, but the global search covers memberships only
    expect((await search(admin, word)).files).toEqual([]);
    expect((await search(auditor, word)).files).toEqual([]);
    expect(paths(await inRepo(admin, secret, word))).toEqual([`${secret}:notes.md`]);
    // repo: does not widen the scope
    expect((await search(o, `${word} repo:${secret}`)).files).toEqual([]);

    // a collaborator sees the repository, and stops seeing it when removed
    await x.post(`/api/v1/repos/${secret}/collaborators`, { username: owner.username, role: 'REPORTER' }).expect(201);
    expect(paths(await search(o, `${word} repo:${secret}`))).toEqual([`${secret}:notes.md`]);
    await x.delete(`/api/v1/repos/${secret}/collaborators/${owner.id}`).expect(204);
    expect((await search(o, `${word} repo:${secret}`)).files).toEqual([]);
    await inRepo(o, secret, word, 404);
  });

  it('S3: an archived repository is searched, a deleted one never', async () => {
    const id = (await createRepo(o, ns, 'eski')).id;
    await commit(o, `${ns}/eski`, [put('old.txt', `${word} arşiv\n`)]);
    await index(id);
    await o.post(`/api/v1/repos/${ns}/eski/archive`, {}).expect(200);
    expect(paths(await search(o, `${word} repo:${ns}/eski`))).toEqual([`${ns}/eski:old.txt`]);
    await o.delete(`/api/v1/repos/${ns}/eski`, {}).expect(204);
    expect((await search(o, `${word} arşiv`)).files).toEqual([]);
    // the sweep drops the rows of deleted repositories
    await jobs.sweep();
    expect(await t.prisma.codeSearchFile.count({ where: { repositoryId: id } })).toBe(0);

    // a deleted project hides its repositories from every search at once
    expect(paths(await search(o, `${word} repo:${api}`))).toEqual([`${api}:server/main.go`]);
    const projectId = (await t.prisma.namespace.findUniqueOrThrow({ where: { path: project } })).projectId!;
    await t.prisma.project.update({ where: { id: projectId }, data: { deletedAt: new Date() } });
    try {
      expect((await search(o, `${word} servis`)).files).toEqual([]);
      await inRepo(o, api, word, 404);
    } finally {
      await t.prisma.project.update({ where: { id: projectId }, data: { deletedAt: null } });
    }
  });

  it('S4: a commit queues the repository; changes, deletions and a force push are indexed', async () => {
    const token = (await o.post('/api/v1/auth/tokens', { name: 'git', scopes: ['repository:write'], expiresInDays: 1 }).expect(201)).body.token as string;
    const id = (await createRepo(o, ns, 'akis')).id;
    const repo = `${ns}/akis`;
    await commit(o, repo, [put('a.txt', `${word} bir\n`), put('b.txt', `${word} iki\n`)]);
    expect((await t.prisma.codeSearchRepo.findUniqueOrThrow({ where: { repositoryId: id } })).state).toBe('QUEUED');
    await index(id);
    expect(paths(await inRepo(o, repo, word))).toEqual([`${repo}:a.txt`, `${repo}:b.txt`]);

    // edit and delete through the browser commit
    await commit(o, repo, [put('a.txt', 'değişti\n'), { op: 'delete', path: 'b.txt' }, put('c.txt', `${word} üç\n`)]);
    await index(id);
    expect(paths(await inRepo(o, repo, word))).toEqual([`${repo}:c.txt`]);

    // a force push with an unrelated history: the index follows the new tree
    const work = await workdir();
    await work.commit('yeni.txt', `${word} zorla\n`);
    const res = await git(['push', '--porcelain', '-f', `http://${ns}:${token}@127.0.0.1:${port}/git/${repo}.git`, 'main'], { cwd: work.dir });
    expect(res.code).toBe(0);
    await index(id);
    expect(paths(await inRepo(o, repo, word))).toEqual([`${repo}:yeni.txt`]);
    const state = await t.prisma.codeSearchRepo.findUniqueOrThrow({ where: { repositoryId: id } });
    expect(state).toMatchObject({ state: 'READY', commitSha: await gitOk(['rev-parse', 'HEAD'], { cwd: work.dir }), branch: 'main', files: 1, partial: false });

    // a feature branch push leaves the index alone
    await gitOk(['checkout', '-q', '-b', 'ozellik'], { cwd: work.dir });
    await work.commit('dal.txt', `${word} özellik\n`);
    expect((await git(['push', '--porcelain', `http://${ns}:${token}@127.0.0.1:${port}/git/${repo}.git`, 'ozellik'], { cwd: work.dir })).code).toBe(0);
    expect((await t.prisma.codeSearchRepo.findUniqueOrThrow({ where: { repositoryId: id } })).state).toBe('READY');

    // a merged pull request reaches the index like a push
    const pr = (await o.post(`/api/v1/repos/${repo}/pulls`, { title: 'Özellik', body: '', source: 'ozellik', target: 'main' }).expect(201)).body as { number: number; headOid: string };
    await o.post(`/api/v1/repos/${repo}/pulls/${pr.number}/merge`, { method: 'merge', expectedHeadOid: pr.headOid }).expect(200);
    expect((await t.prisma.codeSearchRepo.findUniqueOrThrow({ where: { repositoryId: id } })).state).toBe('QUEUED');
    await index(id);
    expect(paths(await inRepo(o, repo, word))).toEqual([`${repo}:dal.txt`, `${repo}:yeni.txt`]);

    // a new default branch is indexed
    await o.patch(`/api/v1/repos/${repo}`, { defaultBranch: 'ozellik' }).expect(200);
    expect((await t.prisma.codeSearchRepo.findUniqueOrThrow({ where: { repositoryId: id } })).state).toBe('QUEUED');
    await index(id);
    expect(paths(await inRepo(o, repo, word))).toEqual([`${repo}:dal.txt`, `${repo}:yeni.txt`]);
  });

  it('S5: binary, large, minified, vendored, lock and secret files stay out; over the limit is partial', async () => {
    const id = (await createRepo(o, ns, 'disari')).id;
    const repo = `${ns}/disari`;
    await commit(o, repo, [
      put('ok.ts', `// ${word} içeride\n`),
      // the secret scan would refuse the commit otherwise: the marker lets it in, the index still leaves it out
      put('.env', `TOKEN_ADI=${word} # tayyar:allow-secret\n`),
      put('.env.example', `TOKEN_ADI=${word}\n`),
      put('certs/server.key', `${word}\n`),
      put('node_modules/lib/index.js', `${word}\n`),
      put('package-lock.json', `{"x":"${word}"}\n`),
      put('dist/app.min.js', `${word}\n`),
      put('gen.js', `${word}${'x'.repeat(5000)}\n`),
      put('big.txt', `${word}\n${'y'.repeat(3000)}\n`),
      { op: 'put', path: 'data.txt', encoding: 'base64', content: Buffer.concat([Buffer.from(`${word}\n`), Buffer.from([0, 1, 2])]).toString('base64') },
      { op: 'put', path: 'latin1.txt', encoding: 'base64', content: Buffer.concat([Buffer.from(word), Buffer.from([0xfe, 0xff])]).toString('base64') },
    ]);
    await index(id);
    expect(paths(await inRepo(o, repo, word))).toEqual([`${repo}:.env.example`, `${repo}:ok.ts`]);

    // CODE_SEARCH_MAX_REPO_FILES = 10 in this app: the eleventh file is not indexed
    const pid = (await createRepo(o, ns, 'kalabalik')).id;
    await commit(o, `${ns}/kalabalik`, Array.from({ length: 12 }, (_, i) => put(`f${String(i).padStart(2, '0')}.txt`, `${word} ${i}\n`)));
    await index(pid);
    const r = await inRepo(o, `${ns}/kalabalik`, word);
    expect(r.total).toBe(10);
    expect(r.partial).toEqual([`${ns}/kalabalik`]);
    expect(await t.prisma.codeSearchRepo.findUniqueOrThrow({ where: { repositoryId: pid } })).toMatchObject({ partial: true, files: 10 });
  });

  it('S6: every character of a term is text; short terms only inside a repository', async () => {
    const lines = async (q: string) => (await inRepo(o, site, q)).files.flatMap((f) => f.groups.flatMap((g) => g.lines.filter((l) => l.ranges.length > 0).map((l) => l.text)));
    expect(await lines('100%')).toEqual(['oran 100% tamam']);
    expect(await lines('a_b')).toEqual(['a_b alt çizgi']);
    expect(await lines(`C:\\temp\\${word}`)).toEqual([`yol C:\\temp\\${word}`]);
    expect(await lines(`"'; DROP TABLE users; --"`)).toEqual(["'; DROP TABLE users; --"]);
    expect((await inRepo(o, site, '%%%')).files).toEqual([]);
    expect((await inRepo(o, site, "' OR '1'='1")).files).toEqual([]);
    expect(await t.prisma.repository.count({ where: { id: siteId } })).toBe(1);

    const short = await o.get(`/api/v1/search/code?q=${encodeURIComponent(`ab ${word}`)}`).expect(400);
    expect(short.body.message).toBe('term_too_short');
    expect((await inRepo(o, site, 'a_')).total).toBeGreaterThan(0);
    for (const [q, error] of [
      ['', 'query_empty'],
      [`${word} ext:ts ext:js`, 'qualifier_repeated'],
      [`${word} lang:klingon`, 'language_unknown'],
    ] as const) {
      expect((await o.get(`/api/v1/search/code?q=${encodeURIComponent(q)}`).expect(400)).body.message).toBe(error);
    }
    await o.get(`/api/v1/search/code?q=${'x'.repeat(2000)}`).expect(400);
  });

  it('S7: qualifiers, case, pages, the count limit and the side filters', async () => {
    expect(paths(await search(o, `${word} ext:md`))).toEqual([`${site}:README.md`]);
    expect(paths(await search(o, `${word} lang:go`))).toEqual([`${api}:server/main.go`]);
    expect(paths(await search(o, `${word} path:src/hooks`))).toEqual([`${site}:src/hooks/useAuth.ts`]);
    expect(paths(await search(o, `${word} repo:${api}`))).toEqual([`${api}:server/main.go`]);
    expect((await inRepo(o, site, 'USEAUTH')).total).toBe(1);
    expect((await inRepo(o, site, 'USEAUTH case:yes')).total).toBe(0);
    expect((await inRepo(o, site, 'useAuth api')).total).toBe(1);

    // pages and the cap: rows written straight into the index of a ready repository
    const id = (await createRepo(o, ns, 'cok')).id;
    const many = `cokdosya${Date.now().toString(36)}`;
    await t.prisma.codeSearchRepo.create({ data: { repositoryId: id, state: 'READY', commitSha: 'a'.repeat(40), branch: 'main' } });
    await t.prisma.codeSearchFile.createMany({
      data: Array.from({ length: 1005 }, (_, i) => ({ repositoryId: id, path: `d/${String(i).padStart(4, '0')}.txt`, blobOid: 'b'.repeat(40), ext: 'txt', language: 'text', size: 10, content: `${many}\n` })),
    });
    // written last, so beyond the first 1001 matches: a path that holds the term still comes first
    await t.prisma.codeSearchFile.create({ data: { repositoryId: id, path: `z/${many}.txt`, blobOid: 'b'.repeat(40), ext: 'txt', language: 'text', size: 10, content: `${many}\n` } });
    const first = await search(o, many);
    expect(first).toMatchObject({ total: 1000, capped: true, page: 1, pageSize: 20 });
    expect(first.files).toHaveLength(20);
    expect(first.files.slice(0, 2).map((f) => f.path)).toEqual([`z/${many}.txt`, 'd/0000.txt']);
    expect((await search(o, many, 2)).files[0]!.path).toBe('d/0019.txt');
    expect(first.facets.repositories).toEqual([{ namespace: ns, slug: 'cok', count: 1001 }]);
    await o.get(`/api/v1/search/code?q=${many}&page=51`).expect(400);
  });

  it('S6: a statement over the time limit is recognised as a timeout (the API answers 503 search_timeout)', async () => {
    const error = await t.prisma
      .$transaction(async (tx) => {
        await tx.$queryRaw`SELECT set_config('statement_timeout', '1', true)`;
        await tx.$queryRaw`SELECT pg_sleep(0.2)`;
      })
      .catch((e: unknown) => e);
    expect(isQueryCanceled(error)).toBe(true);
    expect(isQueryCanceled(new Error('relation "x" does not exist'))).toBe(false);
  });

  it('S8: go to file lists the paths of any branch, tag or commit', async () => {
    const r = RepoPathsResponseSchema.parse((await o.get(`/api/v1/repos/${site}/paths?ref=main`).expect(200)).body);
    expect(r.paths.sort()).toEqual(['README.md', 'src/hooks/useAuth.ts', 'src/special.txt']);
    expect(r.truncated).toBe(false);
    expect(RepoPathsResponseSchema.parse((await o.get(`/api/v1/repos/${site}/paths?ref=${r.commit}`).expect(200)).body).commit).toBe(r.commit);
    await o.get(`/api/v1/repos/${site}/paths?ref=yok`).expect(404);
    await o.get(`/api/v1/repos/${site}/paths?ref=${encodeURIComponent('main:README.md')}`).expect(404);
    await x.get(`/api/v1/repos/${site}/paths?ref=main`).expect(404);
  });

  it('S10: the index status and rebuild for admins; searches are not audited', async () => {
    const status = CodeSearchStatusSchema.parse((await auditor.get('/api/v1/admin/code-search').expect(200)).body);
    expect(status.enabled).toBe(true);
    expect(status.repositories.ready).toBeGreaterThan(0);
    expect(status.diskBytes).toBeGreaterThan(0);
    // the interface shows the search box from the session's features
    expect((await o.get('/api/v1/auth/session').expect(200)).body.features).toEqual({ codeSearch: true });
    await o.get('/api/v1/admin/code-search').expect(403);
    await auditor.post('/api/v1/admin/code-search/rebuild', { repository: site }).expect(403);
    expect((await admin.post('/api/v1/admin/code-search/rebuild', { repository: site }).expect(202)).body).toEqual({ queued: 1 });
    await admin.post('/api/v1/admin/code-search/rebuild', { repository: `${ns}/yok` }).expect(404);
    expect(await t.prisma.codeSearchFile.count({ where: { repositoryId: siteId } })).toBe(0);
    await index(siteId);
    expect((await inRepo(o, site, word)).total).toBe(3);
    const audit = await t.prisma.auditLog.findMany({ where: { action: 'code_search.rebuild_requested', repositoryId: siteId } });
    expect(audit).toHaveLength(1);
    expect(audit[0]!.metadata).toEqual({ scope: site, repositories: 1 });
    // the search term is nowhere in the audit log
    const logs = JSON.stringify(
      await t.prisma.auditLog.findMany({ where: { OR: [{ repositoryId: { in: [siteId, apiId, secretId] } }, { actorId: owner.id }] } }),
      (_k, v: unknown) => (typeof v === 'bigint' ? v.toString() : v),
    );
    expect(logs).not.toContain('USEAUTH');
    expect(logs).not.toContain('DROP TABLE');
  });
});
