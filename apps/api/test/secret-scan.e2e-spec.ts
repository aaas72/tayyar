import { RepositorySchema } from '@tayyar/shared';
import type { Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import type { User } from '../src/generated/prisma/client.js';
import { RepoStorage } from '../src/modules/git/repo-storage.js';
import { SecretScanService } from '../src/modules/secret-scan/secret-scan.service.js';
import { activeSession, as, createTestApp, createUser, type TestApp } from './helpers/app.js';
import { git, gitOk, workdir } from './helpers/git-client.js';
import { gitSync } from './helpers/git-fixture.js';

/** Assembled at run time so that no scanner flags this file. */
const AWS_ID = ['AK', 'IA', 'QW3ERT7YUI2OP4AS'].join('');
const DB_URL = ['postgres://app:', 'S3cr3tPa55w0rd', '@db.internal:5432/app'].join('');

/**
 * Secret scanning on push (PHASE_13 plan P13-03/P13-04, ADR-064, criteria
 * M1–M7): real pushes over HTTPS through the pre-receive hook.
 */
describe('secret scanning on push (e2e)', () => {
  let t: TestApp;
  let port: number;
  let owner: User;
  let ns: string;
  let gitDir: string;
  let repoId: string;
  let ownerS: ReturnType<typeof as>;
  let devS: ReturnType<typeof as>;
  let token: string;
  let work: Awaited<ReturnType<typeof workdir>>;

  const api = () => `/api/v1/repos/${ns}/scan`;
  const remote = () => `http://${owner.username}:${token}@127.0.0.1:${port}/git/${ns}/scan.git`;
  const push = (...refspecs: string[]) => git(['push', '--porcelain', remote(), ...refspecs], { cwd: work.dir });
  const local = (args: string[]) => gitOk(args, { cwd: work.dir });
  const serverOid = (branch: string): string | null => {
    try {
      return gitSync(gitDir, ['rev-parse', '--verify', '--quiet', `refs/heads/${branch}`]);
    } catch {
      return null;
    }
  };
  const rejectedAudits = () => t.prisma.auditLog.findMany({ where: { action: 'git.push.rejected', repositoryId: repoId }, orderBy: { seq: 'desc' } });

  beforeAll(async () => {
    t = await createTestApp({}, false, { internal: true });
    await t.app.listen(0, '127.0.0.1');
    port = ((t.http as Server).address() as AddressInfo).port;
    owner = await createUser(t);
    ns = owner.username;
    await t.prisma.namespace.create({ data: { path: ns, kind: 'USER', userId: owner.id } });
    ownerS = as(t, await activeSession(t, owner));
    const repo = RepositorySchema.parse((await ownerS.post(`/api/v1/repos/${ns}`, { slug: 'scan' }).expect(201)).body);
    expect(repo.secretScanEnabled).toBe(true);
    repoId = repo.id;
    gitDir = t.app.get(RepoStorage).pathFor(repo.id);
    const dev = await createUser(t);
    await ownerS.post(`${api()}/collaborators`, { username: dev.username, role: 'DEVELOPER' }).expect(201);
    devS = as(t, await activeSession(t, dev));
    token = (await ownerS.post('/api/v1/auth/tokens', { name: 'git', scopes: ['repository:write'], expiresInDays: 1 }).expect(201)).body.token as string;
    work = await workdir();
    await work.commit('README.md', '# scan\n');
    const first = await push('main');
    expect(first.code).toBe(0);
  });

  afterAll(async () => {
    await t.close();
  });

  it('M1, M6: a push with a key is refused with file, line and rule; the value is nowhere', async () => {
    const before = serverOid('main');
    await work.commit('src/config.js', `export const region = "eu";\nexport const id = "${AWS_ID}";\n`, 'add config');
    await work.commit('db.ts', `export const url = "${DB_URL}";\n`, 'add db');
    const res = await push('main');
    expect(res.code).not.toBe(0);
    expect(res.stderr).toContain('push reddedildi: gizli bilgi (secret) içeriyor olabilir.');
    expect(res.stderr).toContain('src/config.js:2  AWS erişim anahtarı  AKIA… (20 karakter)');
    expect(res.stderr).toContain('db.ts:1  Parolalı bağlantı adresi');
    expect(res.stderr).toContain('tayyar:allow-secret');
    expect(res.stderr).not.toContain(AWS_ID);
    expect(res.stderr).not.toContain('S3cr3tPa55w0rd');
    expect(serverOid('main')).toBe(before);

    const [audit] = await rejectedAudits();
    expect(audit!.metadata).toMatchObject({ reason: 'secret_detected', repository: `${ns}/scan` });
    const findings = (audit!.metadata as { findings: string[] }).findings;
    expect(findings).toHaveLength(2);
    expect(findings.some((f) => f.startsWith('aws-access-key-id src/config.js:2 '))).toBe(true);
    const everything = JSON.stringify(await t.prisma.auditLog.findMany({ where: { repositoryId: repoId } }), (_k, v) => (typeof v === 'bigint' ? v.toString() : v));
    expect(everything).not.toContain(AWS_ID);
    expect(everything).not.toContain('S3cr3tPa55w0rd');
    await local(['reset', '--hard', 'HEAD~2']);
  });

  it('M2, M3: placeholders, templates and marked lines do not stop a push', async () => {
    await work.commit('.env.example', 'DATABASE_URL=postgres://app:changeme@db/app\nAPI_KEY=your_api_key_here\n', 'env template');
    await work.commit('test/fixture.js', `const id = "${AWS_ID}"; // tayyar:allow-secret test fixture\n`, 'fixture');
    await work.commit('docker-compose.yml', 'DATABASE_URL: postgres://postgres:postgres@localhost:5432/app\n', 'compose');
    const res = await push('main');
    expect(res.code, res.stderr).toBe(0);
  });

  it('M4: only MAINTAINER and up turn the scan off; it is audited and pushes pass while off', async () => {
    await devS.patch(api(), { secretScanEnabled: false }).expect(403);
    const off = RepositorySchema.parse((await ownerS.patch(api(), { secretScanEnabled: false }).expect(200)).body);
    expect(off.secretScanEnabled).toBe(false);
    const audit = await t.prisma.auditLog.findFirstOrThrow({ where: { action: 'repository.secret_scan_changed', repositoryId: repoId }, orderBy: { seq: 'desc' } });
    expect(audit.metadata).toMatchObject({ repository: `${ns}/scan`, enabled: false });

    await work.commit('legacy.js', `const id = "${AWS_ID}";\n`, 'legacy key');
    expect((await push('main')).code).toBe(0);

    await ownerS.patch(api(), { secretScanEnabled: true }).expect(200);
    expect(await t.prisma.auditLog.count({ where: { action: 'repository.secret_scan_changed', repositoryId: repoId, metadata: { path: ['enabled'], equals: true } } })).toBe(1);
  });

  it('M5: commits already on the server are not scanned again; only the new ones are', async () => {
    // main now holds the legacy key (pushed while the scan was off).
    expect((await push('main:refs/heads/copy')).code).toBe(0);
    await work.commit('notes.md', 'nothing secret here\n', 'notes');
    expect((await push('main')).code).toBe(0);
    await local(['tag', 'v1']);
    expect((await push('refs/tags/v1')).code).toBe(0);
  });

  it('merges: a key written while resolving a merge is refused; lines taken from either side are not scanned again', async () => {
    const before = serverOid('main');
    await local(['switch', '-q', '-c', 'side']);
    await work.commit('side.txt', 'side\n', 'side work');
    await local(['switch', '-q', 'main']);
    await work.commit('main.txt', 'main\n', 'main work');
    // an "evil" merge: content that is in neither parent
    await local(['merge', '-q', '--no-ff', '--no-commit', 'side']);
    await work.commit('merged.env', `AWS_ID=${AWS_ID}\n`, 'merge side');
    expect((await local(['rev-list', '--parents', '-n', '1', 'HEAD'])).split(' ')).toHaveLength(3);
    const refused = await push('main');
    expect(refused.code).not.toBe(0);
    expect(refused.stderr).toContain('merged.env:1  AWS erişim anahtarı');
    expect(serverOid('main')).toBe(before);

    // the same merge without the key goes through, and so does merging a branch that
    // brings the legacy key already on the server (pushed while the scan was off)
    await local(['reset', '-q', '--hard', 'HEAD~1']);
    await local(['merge', '-q', '--no-ff', '-m', 'merge side', 'side']);
    expect((await push('main', 'side')).code).toBe(0);
    await local(['fetch', '-q', remote(), 'refs/heads/copy:refs/remotes/o/copy']);
    await local(['merge', '-q', '--no-ff', '-m', 'merge copy', 'refs/remotes/o/copy']);
    expect((await push('main')).code).toBe(0);
  });

  it('M7: a scan that cannot finish lets the push through with a warning and an audit record', async () => {
    const scanner = t.app.get(SecretScanService);
    const spy = vi.spyOn(scanner, 'scan').mockResolvedValueOnce({ complete: false, reason: 'timeout', findings: [] });
    await work.commit('big.txt', 'a lot\n', 'big');
    const res = await push('main');
    spy.mockRestore();
    expect(res.code, res.stderr).toBe(0);
    expect(res.stderr).toContain('secret taraması tamamlanamadı (süre doldu)');
    const audit = await t.prisma.auditLog.findFirstOrThrow({ where: { action: 'git.push.secret_scan_incomplete', repositoryId: repoId } });
    expect(audit.metadata).toMatchObject({ repository: `${ns}/scan`, reason: 'timeout', refs: ['refs/heads/main'] });
  });

  it('a scan that fails (git cannot read the objects) refuses the push: fail closed', async () => {
    const scanner = t.app.get(SecretScanService);
    const spy = vi.spyOn(scanner, 'scan').mockResolvedValueOnce({ complete: false, reason: 'error', findings: [] });
    const before = serverOid('main');
    await work.commit('more.txt', 'more\n', 'more');
    const res = await push('main');
    spy.mockRestore();
    expect(res.code).not.toBe(0);
    expect(res.stderr).toContain('Tayyar: the push could not be verified.');
    expect(serverOid('main')).toBe(before);
    const [audit] = await rejectedAudits();
    expect(audit!.metadata).toMatchObject({ reason: 'secret_scan_failed' });
  });
});
