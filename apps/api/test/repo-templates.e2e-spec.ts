import { ProjectSchema, RepoTemplateSchema, RepositorySchema, type Repository } from '@tayyar/shared';
import { existsSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import { z } from 'zod';
import type { User } from '../src/generated/prisma/client.js';
import { RepoStorage } from '../src/modules/git/repo-storage.js';
import { activeSession, as, createTestApp, createUser, type TestApp } from './helpers/app.js';
import { commitFiles, gitSync } from './helpers/git-fixture.js';

/**
 * Repository templates (PHASE_14 plan P14-04/P14-05, ADR-065, criteria
 * N1–N7): marking, the template list, creating from a template and the
 * starter .gitignore files, against the real database and git.
 */
describe('repository templates (e2e)', () => {
  let t: TestApp;
  let storage: RepoStorage;
  let seq = 0;

  const P = '/api/v1/projects';
  const R = '/api/v1/repos';
  const T = '/api/v1/repo-templates';
  const uniq = (prefix: string) => `${prefix}-${Date.now().toString(36)}${(seq++).toString(36)}`;
  const session = async (user: User) => as(t, await activeSession(t, user));
  const templates = async (user: User) => z.array(RepoTemplateSchema).parse((await (await session(user)).get(T).expect(200)).body);
  const files = (repo: Repository) => gitSync(storage.pathFor(repo.id), ['ls-tree', '-r', '--name-only', repo.defaultBranch]).split('\n');

  async function person(opts: Parameters<typeof createUser>[1] = {}) {
    const user = await createUser(t, opts);
    await t.prisma.namespace.create({ data: { path: user.username, kind: 'USER', userId: user.id } });
    return user;
  }

  async function createRepo(user: User, namespace: string, body: object = {}) {
    const res = await (await session(user)).post(`${R}/${namespace}`, { slug: uniq('r'), ...body }).expect(201);
    return RepositorySchema.parse(res.body);
  }

  /** A template whose history holds a file that is gone from its final tree. */
  async function templateRepo(owner: User, namespace = owner.username) {
    const repo = await createRepo(owner, namespace, { description: 'Site iskeleti', initReadme: true });
    const dir = storage.pathFor(repo.id);
    const first = gitSync(dir, ['rev-parse', 'refs/heads/main']);
    const withOld = commitFiles(
      dir,
      [
        { path: 'README.md', content: '# Site\n' },
        { path: 'old/notes.txt', content: 'eski not, silinecek\n' },
      ],
      { branch: 'main', parent: first },
    );
    const oldBlob = gitSync(dir, ['rev-parse', `${withOld}:old/notes.txt`]);
    commitFiles(
      dir,
      [
        { path: 'README.md', content: '# Site\n' },
        { path: 'site/index.html', content: '<h1>Merhaba</h1>\n' },
        { path: '.tayyar/ci.yml', content: 'jobs: {}\n' },
      ],
      { branch: 'main', parent: withOld },
    );
    return { repo, oldBlob };
  }

  beforeAll(async () => {
    t = await createTestApp();
    storage = t.app.get(RepoStorage);
  });

  afterAll(async () => {
    await t.close();
  });

  it('N1, N2, N7: a new repository gets the final tree as one commit; history never arrives', async () => {
    const owner = await person();
    const { repo: tpl, oldBlob } = await templateRepo(owner);
    const s = await session(owner);

    const marked = RepositorySchema.parse((await s.patch(`${R}/${tpl.fullName}`, { templateScope: 'MEMBERS' }).expect(200)).body);
    expect(marked.templateScope).toBe('MEMBERS');
    const changed = await t.prisma.auditLog.findFirstOrThrow({ where: { action: 'repository.template_changed', repositoryId: tpl.id } });
    expect(changed.metadata).toMatchObject({ repository: tpl.fullName, scope: 'MEMBERS', previousScope: 'NONE' });

    const list = await templates(owner);
    expect(list).toContainEqual(expect.objectContaining({ fullName: tpl.fullName, description: 'Site iskeleti', scope: 'MEMBERS', defaultBranch: 'main' }));

    const fresh = await createRepo(owner, owner.username, { template: tpl.fullName.toUpperCase(), defaultBranch: 'trunk' });
    expect(fresh).toMatchObject({ isEmpty: false, defaultBranch: 'trunk', templateScope: null });
    const dir = storage.pathFor(fresh.id);
    expect(files(fresh)).toEqual(['.tayyar/ci.yml', 'README.md', 'site/index.html']);
    expect(gitSync(dir, ['rev-list', '--count', 'trunk'])).toBe('1');
    expect(gitSync(dir, ['log', '-1', '--format=%an|%ae|%s', 'trunk'])).toBe(`${owner.displayName}|${owner.email}|Initial commit`);
    expect(() => gitSync(dir, ['cat-file', '-e', oldBlob])).toThrow();
    expect(gitSync(dir, ['for-each-ref', '--format=%(refname)'])).toBe('refs/heads/trunk');
    gitSync(dir, ['fsck', '--full', '--strict']);
    // Nothing else is copied: no members, no template flag.
    expect(await t.prisma.repositoryMember.count({ where: { repositoryId: fresh.id } })).toBe(0);

    const created = await t.prisma.auditLog.findFirstOrThrow({ where: { action: 'repository.created', repositoryId: fresh.id } });
    expect(created.metadata).toMatchObject({ template: tpl.fullName, defaultBranch: 'trunk' });
  });

  it('N3: a MEMBERS template is invisible and unusable without access; the answer equals "not found"', async () => {
    const owner = await person();
    const { repo: tpl } = await templateRepo(owner);
    await (await session(owner)).patch(`${R}/${tpl.fullName}`, { templateScope: 'MEMBERS' }).expect(200);
    const stranger = await person();
    const admin = await person({ role: 'ADMIN' });

    for (const user of [stranger, admin]) {
      expect((await templates(user)).map((x) => x.fullName)).not.toContain(tpl.fullName);
      const s = await session(user);
      const hidden = await s.post(`${R}/${user.username}`, { slug: uniq('r'), template: tpl.fullName }).expect(404);
      const missing = await s.post(`${R}/${user.username}`, { slug: uniq('r'), template: `${owner.username}/yok-boyle-bir-repo` }).expect(404);
      expect(hidden.body.message).toBe('template_not_found');
      expect(missing.body.message).toBe(hidden.body.message);
    }

    // A collaborator may use it.
    const collaborator = await person();
    await (await session(owner)).post(`${R}/${tpl.fullName}/collaborators`, { username: collaborator.username, role: 'REPORTER' }).expect(201);
    expect((await templates(collaborator)).map((x) => x.fullName)).toContain(tpl.fullName);
    const used = await createRepo(collaborator, collaborator.username, { template: tpl.fullName });
    expect(files(used)).toContain('site/index.html');

    // Not a template (any more): not usable.
    await (await session(owner)).patch(`${R}/${tpl.fullName}`, { templateScope: null }).expect(200);
    await (await session(collaborator)).post(`${R}/${collaborator.username}`, { slug: uniq('r'), template: tpl.fullName }).expect(404);
  });

  it('N4: only a system ADMIN makes a template company-wide; then everyone uses it without reading the repository', async () => {
    const owner = await person({ role: 'PROJECT_MANAGER' });
    const project = ProjectSchema.parse(
      (await (await session(owner)).post(P, { slug: uniq('p'), name: 'Şablon projesi', ownerUsername: owner.username }).expect(201)).body,
    );
    const { repo: tpl } = await templateRepo(owner, project.slug);
    const s = await session(owner);

    const refused = await s.patch(`${R}/${tpl.fullName}`, { templateScope: 'EVERYONE' }).expect(403);
    expect(refused.body.message).toBe('template_everyone_admin_only');
    expect((await t.prisma.repository.findUniqueOrThrow({ where: { id: tpl.id } })).templateScope).toBeNull();

    // Settings are no ADMIN override (permissions.ts): a non-member ADMIN cannot, a member ADMIN can.
    const admin = await person({ role: 'ADMIN' });
    const adminS = await session(admin);
    await adminS.patch(`${R}/${tpl.fullName}`, { templateScope: 'EVERYONE' }).expect(403);
    await s.post(`${P}/${project.slug}/members`, { username: admin.username, role: 'MAINTAINER' }).expect(201);
    const everyone = await adminS.patch(`${R}/${tpl.fullName}`, { templateScope: 'EVERYONE' }).expect(200);
    expect(RepositorySchema.parse(everyone.body).templateScope).toBe('EVERYONE');
    const audit = await t.prisma.auditLog.findFirstOrThrow({ where: { action: 'repository.template_changed', repositoryId: tpl.id }, orderBy: { seq: 'desc' } });
    expect(audit.metadata).toMatchObject({ scope: 'EVERYONE', previousScope: 'NONE' });
    expect(audit.actorId).toBe(admin.id);

    // From administration a non-member ADMIN sets it too, only with a reason (audited override); others get 403.
    const outsider = await person({ role: 'ADMIN' });
    const outsiderS = await session(outsider);
    const adminPath = `/api/v1/admin/repos/${tpl.fullName}/template`;
    await outsiderS.put(adminPath, { scope: 'MEMBERS' }).expect(400);
    await (await session(await person())).put(adminPath, { scope: 'EVERYONE', reason: 'deneme' }).expect(403);
    await s.put(adminPath, { scope: 'EVERYONE', reason: 'deneme' }).expect(403);
    await outsiderS.put(`/api/v1/admin/repos/${owner.username}/yok/template`, { scope: 'EVERYONE', reason: 'deneme' }).expect(404);
    const viaAdmin = await outsiderS.put(adminPath, { scope: 'MEMBERS', reason: 'Proje sahibi istedi' }).expect(200);
    expect(RepositorySchema.parse(viaAdmin.body).templateScope).toBe('MEMBERS');
    const overridden = await t.prisma.auditLog.findFirstOrThrow({ where: { action: 'repository.template_changed', repositoryId: tpl.id }, orderBy: { seq: 'desc' } });
    expect(overridden).toMatchObject({ actorId: outsider.id, adminOverride: true });
    expect(overridden.metadata).toMatchObject({ scope: 'MEMBERS', previousScope: 'EVERYONE', reason: 'Proje sahibi istedi' });
    await outsiderS.put(adminPath, { scope: 'EVERYONE', reason: 'Kurumsal site şablonu' }).expect(200);

    const anyone = await person();
    const list = await templates(anyone);
    const index = list.findIndex((x) => x.fullName === tpl.fullName);
    expect(index).toBeGreaterThanOrEqual(0);
    expect(list[index]!.scope).toBe('EVERYONE');
    // Company-wide ones come first.
    expect(list.slice(0, index).every((x) => x.scope === 'EVERYONE')).toBe(true);
    const copy = await createRepo(anyone, anyone.username, { template: tpl.fullName });
    expect(files(copy)).toEqual(['.tayyar/ci.yml', 'README.md', 'site/index.html']);
    // Using it does not open the template itself.
    await (await session(anyone)).get(`${R}/${tpl.fullName}`).expect(404);

    // The project owner may narrow it again.
    const narrowed = await s.patch(`${R}/${tpl.fullName}`, { templateScope: 'MEMBERS' }).expect(200);
    expect(RepositorySchema.parse(narrowed.body).templateScope).toBe('MEMBERS');
    expect((await templates(anyone)).map((x) => x.fullName)).not.toContain(tpl.fullName);
  });

  it('N5: empty and deleted templates are refused and leave nothing on disk', async () => {
    const owner = await person();
    const s = await session(owner);
    const empty = await createRepo(owner, owner.username, { initReadme: false });
    await s.patch(`${R}/${empty.fullName}`, { templateScope: 'MEMBERS' }).expect(200);
    expect((await templates(owner)).map((x) => x.fullName)).not.toContain(empty.fullName);
    const before = readdirSync(join(t.gitRoot, 'repositories'), { recursive: true }).length;
    const slug = uniq('r');
    const res = await s.post(`${R}/${owner.username}`, { slug, template: empty.fullName }).expect(409);
    expect(res.body.message).toBe('template_empty');
    expect(await t.prisma.repository.count({ where: { slug } })).toBe(0);
    expect(readdirSync(join(t.gitRoot, 'repositories'), { recursive: true }).length).toBe(before);
    expect(readdirSync(join(t.gitRoot, 'tmp'))).toHaveLength(0);

    const { repo: gone } = await templateRepo(owner);
    await s.patch(`${R}/${gone.fullName}`, { templateScope: 'MEMBERS' }).expect(200);
    await s.delete(`${R}/${gone.fullName}`).expect(204);
    expect((await templates(owner)).map((x) => x.fullName)).not.toContain(gone.fullName);
    await s.post(`${R}/${owner.username}`, { slug: uniq('r'), template: gone.fullName }).expect(404);
  });

  it('N6: a starter .gitignore joins the first commit; never together with a template', async () => {
    const owner = await person();
    const node = await createRepo(owner, owner.username, { initReadme: true, gitignore: 'node' });
    expect(files(node)).toEqual(['.gitignore', 'README.md']);
    const content = gitSync(storage.pathFor(node.id), ['cat-file', 'blob', 'main:.gitignore']);
    expect(content.split('\n')).toEqual(expect.arrayContaining(['node_modules/', '.next/', '.env', '.env.*', '!.env.example']));

    const python = await createRepo(owner, owner.username, { gitignore: 'python' });
    expect(python.isEmpty).toBe(false);
    expect(files(python)).toEqual(['.gitignore']);
    expect(gitSync(storage.pathFor(python.id), ['cat-file', 'blob', 'main:.gitignore'])).toContain('__pycache__/');
    const audit = await t.prisma.auditLog.findFirstOrThrow({ where: { action: 'repository.created', repositoryId: python.id } });
    expect(audit.metadata).toMatchObject({ gitignore: 'python', initReadme: false });

    const s = await session(owner);
    const { repo: tpl } = await templateRepo(owner);
    await s.patch(`${R}/${tpl.fullName}`, { templateScope: 'MEMBERS' }).expect(200);
    await s.post(`${R}/${owner.username}`, { slug: uniq('r'), template: tpl.fullName, initReadme: true }).expect(400);
    await s.post(`${R}/${owner.username}`, { slug: uniq('r'), template: tpl.fullName, gitignore: 'node' }).expect(400);
    await s.post(`${R}/${owner.username}`, { slug: uniq('r'), gitignore: 'ruby' }).expect(400);
    await s.post(`${R}/${owner.username}`, { slug: uniq('r'), template: '../../etc' }).expect(400);
  });

  it('only repository admins change the template flag; readers see it', async () => {
    const owner = await person();
    const { repo: tpl } = await templateRepo(owner);
    const developer = await person();
    await (await session(owner)).post(`${R}/${tpl.fullName}/collaborators`, { username: developer.username, role: 'DEVELOPER' }).expect(201);
    const dev = await session(developer);
    await dev.patch(`${R}/${tpl.fullName}`, { templateScope: 'MEMBERS' }).expect(403);
    await (await session(owner)).patch(`${R}/${tpl.fullName}`, { templateScope: 'MEMBERS' }).expect(200);
    expect(RepositorySchema.parse((await dev.get(`${R}/${tpl.fullName}`).expect(200)).body).templateScope).toBe('MEMBERS');
    const listed = (await dev.get(R).expect(200)).body.items as Array<{ fullName: string; templateScope: string | null }>;
    expect(listed.find((r) => r.fullName === tpl.fullName)?.templateScope).toBe('MEMBERS');
    expect(existsSync(storage.pathFor(tpl.id))).toBe(true);
  });
});
