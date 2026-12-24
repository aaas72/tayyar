import { spawn } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, statSync, utimesSync, writeFileSync } from 'node:fs';
import { createServer as createHttpServer, request as httpRequest, type Server } from 'node:http';
import { createServer, type AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import request from 'supertest';
import { DEPLOY_PATHS, DeployLinkSchema, DeployTargetListSchema, RepositorySchema, deployTargetsPath } from '@tayyar/shared';
import type { User } from '../src/generated/prisma/client.js';
import { RepoStorage } from '../src/modules/git/repo-storage.js';
import { ORIGIN, activeSession, as, createTestApp, createUser, randomIp, type TestApp } from './helpers/app.js';
import { commitFiles } from './helpers/git-fixture.js';

const freePort = () =>
  new Promise<number>((resolve, reject) => {
    const s = createServer();
    s.once('error', reject);
    s.listen(0, '127.0.0.1', () => {
      const { port } = s.address() as { port: number };
      s.close(() => resolve(port));
    });
  });

/** Runs a program without blocking the event loop (the server it calls lives in this process). */
const run = (file: string, args: string[], env: Record<string, string>, input?: string) =>
  new Promise<{ status: number | null; out: string }>((resolve, reject) => {
    const child = spawn(file, args, { env, shell: false, timeout: 60_000 });
    let out = '';
    child.stdout.on('data', (d: Buffer) => (out += d.toString()));
    child.stderr.on('data', (d: Buffer) => (out += d.toString()));
    child.on('error', reject);
    child.on('close', (status) => resolve({ status, out }));
    child.stdin.end(input ?? '');
  });

/**
 * What nginx does in front of the API: Git paths (`/<ns>/<repo>.git/…`) go to
 * `/git/…` on the API, everything else passes through unchanged.
 */
function frontProxy(apiPort: number): Server {
  return createHttpServer((req, res) => {
    const path = /^\/[^/]+\/[^/]+\.git(\/|$)/.test(req.url ?? '') ? `/git${req.url}` : req.url;
    const upstream = httpRequest({ host: '127.0.0.1', port: apiPort, method: req.method, path, headers: req.headers }, (up) => {
      res.writeHead(up.statusCode ?? 502, up.headers);
      up.pipe(res);
    });
    upstream.on('error', () => res.writeHead(502).end());
    req.pipe(upstream);
  });
}

/** "Connect a server" (ADR-082): one-time command → install script → the server pulls and reports. Real sh, git and curl. */
describe('Deploy targets (e2e)', () => {
  let t: TestApp;
  let proxy: Server;
  let origin: string;
  let owner: User;
  let o: ReturnType<typeof as>;
  let home: string;
  let env: Record<string, string>;
  let fullName: string;
  let gitDir: string;
  let head: string;
  const site = () => join(home, 'www', 'site');

  const files = (index: string, extra: { path: string; content: string }[] = []) => [{ path: 'index.html', content: index }, { path: 'css/site.css', content: 'body{}' }, ...extra];
  const link = (body: object, who = o) => who.post(`${deployTargetsPath(fullName)}/link`, body);
  const targets = async () => DeployTargetListSchema.parse((await o.get(deployTargetsPath(fullName)).expect(200)).body).items;
  const install = (command: string) => run('/bin/sh', ['-s'], env, `${command.replace(/^curl -fsSL (\S+) \| sh$/, 'curl -fsSL $1')} | sh`);
  const base = (id: string) => join(home, '.tayyar-deploy', id);

  beforeAll(async () => {
    const port = await freePort();
    origin = `http://127.0.0.1:${port}`;
    t = await createTestApp({ APP_ORIGINS: [origin, ORIGIN] });
    await t.app.listen(0, '127.0.0.1');
    proxy = frontProxy(((t.http as unknown as Server).address() as AddressInfo).port);
    await new Promise<void>((resolve) => proxy.listen(port, '127.0.0.1', resolve));
    owner = await createUser(t);
    await t.prisma.namespace.create({ data: { path: owner.username, kind: 'USER', userId: owner.id } });
    o = as(t, await activeSession(t, owner));
    const repo = RepositorySchema.parse((await o.post(`/api/v1/repos/${owner.username}`, { slug: 'site' }).expect(201)).body);
    fullName = repo.fullName;
    gitDir = t.app.get(RepoStorage).pathFor(repo.id);
    head = commitFiles(gitDir, files('<h1>bir</h1>', [{ path: 'eski.txt', content: 'silinecek' }]), { branch: 'main' });
    home = mkdtempSync(join(tmpdir(), 'tayyar-deploy-'));
    env = { PATH: process.env.PATH ?? '', HOME: home, GIT_CONFIG_NOSYSTEM: '1', LC_ALL: 'C.UTF-8', TAYYAR_DEPLOY_NO_CRON: '1' };
  });

  afterAll(async () => {
    rmSync(home, { recursive: true, force: true });
    await new Promise((resolve) => proxy.close(resolve));
    await t.close();
  });

  it('only people who manage the repository see and connect servers; the request is checked', async () => {
    const stranger = as(t, await activeSession(t, await createUser(t)));
    await stranger.get(deployTargetsPath(fullName)).expect(404);
    await request(t.http).get(deployTargetsPath(fullName)).expect(401);
    const body = { branch: 'main', directory: '/var/www/site', command: '' };
    expect((await link({ ...body, branch: 'yok' }).expect(404)).body.message).toBe('ref_not_found');
    for (const directory of ['www/site', '/', '/var/../etc', '/var/www/$(id)', "/var/www/a'b"]) await link({ ...body, directory }).expect(400);
    await link({ ...body, command: 'a\nb' }).expect(400);
    expect(await targets()).toEqual([]);
  });

  it('the pasted command installs the server: files in the folder, no .git there, the command run, the result reported', async () => {
    const issued = DeployLinkSchema.parse((await link({ branch: 'main', directory: site(), command: 'echo derlendi > derleme.txt' }).expect(201)).body);
    expect(issued.command).toMatch(new RegExp(`^curl -fsSL ${origin}/api/v1/deploy/connect/[A-Za-z0-9_-]{24} \\| sh$`));
    const script = await request(t.http).get(new URL(issued.url).pathname).expect(200);
    expect(script.headers['cache-control']).toBe('no-store');
    expect(script.text.trimEnd().endsWith('main')).toBe(true);

    const done = await install(issued.command);
    expect(done.out).toContain('✓ Sunucu bağlandı');
    expect(done.out).toContain('Zamanlama kurulamadı'); // TAYYAR_DEPLOY_NO_CRON: this test never touches a crontab
    expect(done.status).toBe(0);
    expect(done.out).not.toMatch(/tyrd_/);

    expect(readFileSync(join(site(), 'index.html'), 'utf8')).toBe('<h1>bir</h1>');
    expect(readFileSync(join(site(), 'css', 'site.css'), 'utf8')).toBe('body{}');
    expect(readFileSync(join(site(), 'derleme.txt'), 'utf8').trim()).toBe('derlendi');
    expect(existsSync(join(site(), '.git'))).toBe(false);

    const [target] = await targets();
    expect(target).toMatchObject({ branch: 'main', directory: site(), command: 'echo derlendi > derleme.txt', lastStatus: 'SUCCESS', lastFailure: null, lastDeployedSha: head, createdBy: owner.username });
    expect(target!.lastSeenAt).not.toBeNull();
    expect(target!.prefix).toMatch(/^tyrd_.{8}$/);
    // the token is in files only this user reads, never in the folder that is served
    const dir = base(target!.id);
    for (const f of ['token', 'curlrc', 'askpass', 'deploy.sh']) expect(statSync(join(dir, f)).mode & 0o077).toBe(0);
    expect(readdirSync(site()).sort()).toEqual(['css', 'derleme.txt', 'eski.txt', 'index.html']);

    // the code is spent
    const again = await install(issued.command);
    expect(again.status).toBe(1);
    expect(again.out).toContain('Kod geçersiz');

    const audit = await t.prisma.auditLog.findMany({ where: { action: { in: ['deploy_target.link_issued', 'deploy_target.connected'] }, repositoryId: (await t.prisma.repository.findFirstOrThrow({ where: { activeSlug: 'site', namespace: { path: owner.username } } })).id } });
    expect(audit.map((a) => a.action).sort()).toEqual(['deploy_target.connected', 'deploy_target.link_issued']);
    expect(JSON.stringify(audit.map((a) => a.metadata))).not.toContain(readFileSync(join(dir, 'token'), 'utf8').trim());
  });

  it('a new commit reaches the folder on the next run: changed and removed files follow, files outside the repository stay', async () => {
    const [target] = await targets();
    mkdirSync(join(site(), 'yuklemeler'));
    writeFileSync(join(site(), 'yuklemeler', 'foto.txt'), 'kullanıcı dosyası');
    writeFileSync(join(site(), '.env'), 'GIZLI=1');
    const deploy = () => run('/bin/sh', [join(base(target!.id), 'deploy.sh')], env);

    // nothing new: nothing happens
    rmSync(join(site(), 'derleme.txt'));
    expect((await deploy()).status).toBe(0);
    expect(existsSync(join(site(), 'derleme.txt'))).toBe(false);

    head = commitFiles(gitDir, files('<h1>iki</h1>', [{ path: 'yeni.html', content: 'yeni' }]), { branch: 'main', parent: head, message: 'ikinci' });
    expect((await deploy()).status).toBe(0);
    expect(readFileSync(join(site(), 'index.html'), 'utf8')).toBe('<h1>iki</h1>');
    expect(existsSync(join(site(), 'yeni.html'))).toBe(true);
    expect(existsSync(join(site(), 'eski.txt'))).toBe(false);
    expect(readFileSync(join(site(), 'yuklemeler', 'foto.txt'), 'utf8')).toBe('kullanıcı dosyası');
    expect(readFileSync(join(site(), '.env'), 'utf8')).toBe('GIZLI=1');
    expect(readFileSync(join(site(), 'derleme.txt'), 'utf8').trim()).toBe('derlendi');
    expect((await targets())[0]).toMatchObject({ lastStatus: 'SUCCESS', lastDeployedSha: head });
  });

  it('the token reads its own repository and nothing else: no push, no other repository, no API', async () => {
    const [target] = await targets();
    const dir = base(target!.id);
    const token = readFileSync(join(dir, 'token'), 'utf8').trim();
    const git = (args: string[]) => run('git', ['-c', 'credential.helper=', ...args], { ...env, GIT_ASKPASS: join(dir, 'askpass'), GIT_TERMINAL_PROMPT: '0' });
    const url = (name: string) => `${origin.replace('://', '://deploy@')}/${name}.git`;
    expect((await git(['ls-remote', url(fullName), 'refs/heads/main'])).out).toContain(head);

    const other = RepositorySchema.parse((await o.post(`/api/v1/repos/${owner.username}`, { slug: 'baska' }).expect(201)).body);
    commitFiles(t.app.get(RepoStorage).pathFor(other.id), files('x'), { branch: 'main' });
    const denied = await git(['ls-remote', url(other.fullName)]);
    expect(denied.status).not.toBe(0);
    expect(denied.out).toMatch(/not found/i);

    const work = join(home, 'klon');
    expect((await git(['clone', '-q', url(fullName), work])).status).toBe(0);
    const push = await run('git', ['-c', 'credential.helper=', '-C', work, 'push', 'origin', 'HEAD:refs/heads/kacak'], { ...env, GIT_ASKPASS: join(dir, 'askpass'), GIT_TERMINAL_PROMPT: '0' });
    expect(push.status).not.toBe(0);
    expect(push.out).toMatch(/403|can only read/);

    await request(t.http).get(deployTargetsPath(fullName)).set('Authorization', `Bearer ${token}`).expect(401);
    await request(t.http).get(`/api/v1/repos/${fullName}`).set('Authorization', `Bearer ${token}`).expect(401);
    // the report route takes only a live deploy token
    const report = (auth: string) => request(t.http).post(DEPLOY_PATHS.report).set('Origin', origin).set('X-Forwarded-For', randomIp()).set('Authorization', auth).send({ sha: head, status: 'success' });
    await report('Bearer tyrd_yanlis').expect(401);
    await report(`Bearer ${token}`).expect(204);
  });

  it('a failing command is reported once, with its reason, and does not repeat every minute', async () => {
    const issued = DeployLinkSchema.parse((await link({ branch: 'main', directory: join(home, 'www', 'bozuk'), command: 'echo once >> sayac.txt; exit 3' }).expect(201)).body);
    const done = await install(issued.command);
    expect(done.status).toBe(1);
    expect(done.out).toContain('İlk yayın başarısız');
    const failing = (await targets()).find((x) => x.directory.endsWith('bozuk'))!;
    expect(failing).toMatchObject({ lastStatus: 'FAILURE', lastFailure: 'command_failed', lastDeployedSha: head });
    // the next minute: same commit, nothing runs again
    await run('/bin/sh', [join(base(failing.id), 'deploy.sh')], env);
    expect(readFileSync(join(home, 'www', 'bozuk', 'sayac.txt'), 'utf8')).toBe('once\n');
  });

  it('a lock left by a killed run is taken over after 30 minutes, then the next run deploys', async () => {
    const target = (await targets()).find((x) => x.directory === site())!;
    const lock = join(base(target.id), 'lock');
    mkdirSync(lock);
    const deploy = () => run('/bin/sh', [join(base(target.id), 'deploy.sh')], env);
    head = commitFiles(gitDir, files('<h1>kilit</h1>'), { branch: 'main', parent: head, message: 'kilit sonrası' });
    // a fresh lock: another run is busy, this one leaves it alone
    expect((await deploy()).status).toBe(0);
    expect(existsSync(lock)).toBe(true);
    expect(readFileSync(join(site(), 'index.html'), 'utf8')).toBe('<h1>iki</h1>');
    // 31 minutes old: taken over, and the following run deploys
    const old = new Date(Date.now() - 31 * 60_000);
    utimesSync(lock, old, old);
    expect((await deploy()).status).toBe(0);
    expect(existsSync(lock)).toBe(false);
    expect((await deploy()).status).toBe(0);
    expect(readFileSync(join(site(), 'index.html'), 'utf8')).toBe('<h1>kilit</h1>');
  });

  it('removing the connection ends the access at once; the files on the server stay', async () => {
    const [failing, target] = await targets();
    expect(target!.directory).toBe(site());
    await o.delete(`${deployTargetsPath(fullName)}/${target!.id}`).expect(204);
    await o.delete(`${deployTargetsPath(fullName)}/${target!.id}`).expect(404);
    expect((await targets()).map((x) => x.id)).toEqual([failing!.id]);

    commitFiles(gitDir, files('<h1>üç</h1>'), { branch: 'main', parent: head, message: 'üçüncü' });
    const after = await run('/bin/sh', [join(base(target!.id), 'deploy.sh')], env);
    expect(after.status).toBe(0); // no answer: it waits for the next minute
    expect(readFileSync(join(site(), 'index.html'), 'utf8')).toBe('<h1>kilit</h1>');
    const token = readFileSync(join(base(target!.id), 'token'), 'utf8').trim();
    await request(t.http).post(DEPLOY_PATHS.report).set('Origin', origin).set('X-Forwarded-For', randomIp()).set('Authorization', `Bearer ${token}`).send({ sha: head, status: 'success' }).expect(401);
    const revoked = await t.prisma.auditLog.findFirstOrThrow({ where: { action: 'deploy_target.revoked', targetId: target!.id } });
    expect(revoked.actorId).toBe(owner.id);
  });
});
