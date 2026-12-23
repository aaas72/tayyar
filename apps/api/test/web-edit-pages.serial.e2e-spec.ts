import { RepositorySchema, WebCommitResponseSchema } from '@tayyar/shared';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { PagesBuildJobs } from '../src/modules/pages/pages-build.jobs.js';
import { PagesStorage } from '../src/modules/pages/pages-storage.js';
import { activeSession, as, createTestApp, createUser, type TestApp } from './helpers/app.js';

/**
 * PHASE_16 plan P8 (ADR-067 §11): a browser commit to the site's branch
 * builds the Pages site like a push. Serial: the build queue is claimed
 * globally, so no other file may build at the same time.
 */
describe('web commits publish Pages (e2e, serial)', () => {
  let t: TestApp;

  beforeAll(async () => {
    t = await createTestApp({ PAGES_DOMAIN: 'pages.test', PAGES_SCHEME: 'http', PAGES_PORT: '8080', SCHEDULER_ENABLED: false }, false, { internal: true });
  });
  afterAll(async () => {
    await t.close();
  });

  it('P8: a browser edit of the source branch goes live', async () => {
    const owner = await createUser(t);
    const ns = owner.username;
    await t.prisma.namespace.create({ data: { path: ns, kind: 'USER', userId: owner.id } });
    const o = as(t, await activeSession(t, owner));
    const repo = RepositorySchema.parse((await o.post(`/api/v1/repos/${ns}`, { slug: 'site' }).expect(201)).body);
    const api = `/api/v1/repos/${ns}/site`;
    const jobs = t.app.get(PagesBuildJobs);
    const commit = async (baseOid: string | null, content: string) =>
      WebCommitResponseSchema.parse(
        (
          await o
            .post(`${api}/commits`, {
              branch: 'main',
              baseOid,
              message: 'index.html güncellendi',
              changes: [{ op: 'put', path: 'index.html', encoding: 'utf8', content }],
              target: { kind: 'direct' },
            })
            .expect(201)
        ).body,
      );

    // other files may have left builds in the queue: look at this site's builds only
    const builds = () => t.prisma.pagesBuild.findMany({ where: { site: { repositoryId: repo.id } }, orderBy: { createdAt: 'desc' } });
    const first = await commit(null, '<h1>v1</h1>\n');
    await o.put(`${api}/pages`, { source: 'branch', branch: 'main', folder: '/' }).expect(200);
    await jobs.buildNow();
    expect((await builds())[0]).toMatchObject({ sha: first.commit, state: 'READY' });

    const second = await commit(first.commit, '<h1>tarayıcıdan</h1>\n');
    expect((await builds())[0]).toMatchObject({ sha: second.commit, state: 'QUEUED' });
    await jobs.buildNow();
    expect((await builds())[0]).toMatchObject({ sha: second.commit, state: 'READY' });
    const site = await t.prisma.pagesSite.findUniqueOrThrow({ where: { repositoryId: repo.id } });
    expect(readFileSync(join(t.app.get(PagesStorage).buildDir(site.id, site.liveBuildId!), 'index.html'), 'utf8')).toBe('<h1>tarayıcıdan</h1>\n');
  });
});
