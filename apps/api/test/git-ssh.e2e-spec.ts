import { spawn } from 'node:child_process';
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { User } from '../src/generated/prisma/client.js';
import { RepoStorage } from '../src/modules/git/repo-storage.js';
import { HookContextService } from '../src/modules/git-transport/hook-context.service.js';
import { activeSession, as, createTestApp, createUser, type TestApp } from './helpers/app.js';
import { git, gitOk, workdir } from './helpers/git-client.js';
import { gitSync } from './helpers/git-fixture.js';
import { generateKey } from './helpers/ssh-key.js';

const SSH_TOKEN = 'e2e-ssh-internal-token-0123456789abcdef';
const GIT_SSH_SRC = join(import.meta.dirname, '..', '..', 'git-ssh', 'src');
const KEYS = join(GIT_SSH_SRC, 'keys.mjs');
const SERVE = join(GIT_SSH_SRC, 'serve.mjs');

/**
 * Git over SSH without sshd (PHASE_5 plan E2, E4, E5, E7): the real git
 * client talks through a stand-in `ssh` that does what sshd does for us —
 * AuthorizedKeysCommand (tayyar-keys) to find the key, then the forced
 * command (tayyar-serve) with SSH_ORIGINAL_COMMAND. The container test
 * with the real sshd is part of the stack check (P5-11).
 */
describe('Git over SSH through tayyar-serve (e2e)', () => {
  let t: TestApp;
  let dir: string;
  let config: string;
  let fakeSsh: string;
  let owner: User;
  let ns: string;
  let ownerKey: ReturnType<typeof generateKey>;

  const session = async (user: User) => as(t, await activeSession(t, user));
  const addKey = async (user: User) => {
    const key = generateKey(dir);
    await (await session(user)).post('/api/v1/user/ssh-keys', { title: 'k', key: key.pub }).expect(201);
    return key;
  };
  /** git with the stand-in ssh presenting `key` */
  const sshGit = (args: string[], key: { fingerprint: string }, opts: { cwd?: string; env?: Record<string, string> } = {}) =>
    git(['-c', 'ssh.variant=ssh', ...args], { cwd: opts.cwd, env: { GIT_SSH: fakeSsh, FAKE_SSH_FINGERPRINT: key.fingerprint, ...opts.env } });
  const url = (repo = 'app') => `ssh://git@127.0.0.1:2222/${ns}/${repo}.git`;

  /** tayyar-serve run directly, as sshd would after a successful login */
  const serve = (keyId: string, command: string | undefined, configPath = config) =>
    new Promise<{ code: number; stderr: string }>((resolve) => {
      const env: Record<string, string> = { TAYYAR_SSH_CONFIG: configPath, SSH_CONNECTION: '127.0.0.1 40000 127.0.0.1 2222' };
      if (command !== undefined) env.SSH_ORIGINAL_COMMAND = command;
      const child = spawn(process.execPath, [SERVE, keyId], { env, stdio: ['ignore', 'ignore', 'pipe'] });
      let stderr = '';
      child.stderr.on('data', (c: Buffer) => (stderr += c.toString()));
      child.on('close', (code) => resolve({ code: code ?? -1, stderr }));
    });

  beforeAll(async () => {
    t = await createTestApp({ GIT_SSH_INTERNAL_TOKEN: SSH_TOKEN, GIT_SSH_URL: 'ssh://git@git.example.test:2222' }, false, { internal: true });
    dir = mkdtempSync(join(tmpdir(), 'tayyar-e2e-gitssh-'));
    config = join(dir, 'config.json');
    writeFileSync(
      config,
      JSON.stringify({
        internalApi: t.app.get(HookContextService).internalUrl,
        token: SSH_TOKEN,
        storageRoot: t.gitRoot,
        gitBinary: '/usr/bin/git',
        pushMaxBytes: 64 * 1024 * 1024,
      }),
    );
    fakeSsh = join(dir, 'fake-ssh.mjs');
    writeFileSync(
      fakeSsh,
      `#!${process.execPath}
import { spawn, spawnSync } from 'node:child_process';
const args = process.argv.slice(2);
const command = args.at(-1);
const sendsProtocol = args.some((a, i) => a === '-o' && args[i + 1] === 'SendEnv=GIT_PROTOCOL');
const keys = spawnSync(process.execPath, [${JSON.stringify(KEYS)}, process.env.FAKE_SSH_FINGERPRINT ?? ''], { env: { TAYYAR_SSH_CONFIG: ${JSON.stringify(config)} }, encoding: 'utf8' });
const match = /^restrict,command="\\/usr\\/local\\/bin\\/tayyar-serve ([0-9a-f-]{36})" \\S+ \\S+\\n$/.exec(keys.stdout);
if (!match) {
  process.stderr.write('git@127.0.0.1: Permission denied (publickey).\\n');
  process.exit(255);
}
const env = { TAYYAR_SSH_CONFIG: ${JSON.stringify(config)}, SSH_ORIGINAL_COMMAND: command, SSH_CONNECTION: '127.0.0.1 40000 127.0.0.1 2222' };
if (sendsProtocol && process.env.GIT_PROTOCOL) env.GIT_PROTOCOL = process.env.GIT_PROTOCOL;
const child = spawn(process.execPath, [${JSON.stringify(SERVE)}, match[1]], { env, stdio: 'inherit' });
child.on('close', (code) => process.exit(code ?? 1));
`,
    );
    chmodSync(fakeSsh, 0o755);

    owner = await createUser(t);
    ns = owner.username;
    await t.prisma.namespace.create({ data: { path: ns, kind: 'USER', userId: owner.id } });
    await (await session(owner)).post(`/api/v1/repos/${ns}`, { slug: 'app' }).expect(201);
    ownerKey = await addKey(owner);
  });

  afterAll(async () => {
    await t.close();
  });

  describe('clone, fetch and push (E2)', () => {
    let work: Awaited<ReturnType<typeof workdir>>;
    let first: string;

    it('pushes into the empty repository; the push is audited as an SSH key push', async () => {
      work = await workdir();
      first = await work.commit('README.md', '# ssh\n');
      const push = await sshGit(['push', url(), 'main'], ownerKey, { cwd: work.dir });
      expect(push.stderr).not.toContain('fatal');
      expect(push.code).toBe(0);
      const refs = (await (await session(owner)).get(`/api/v1/repos/${ns}/app/refs`).expect(200)).body;
      expect(refs.branches).toEqual([{ name: 'main', oid: first }]);
      const audit = await t.prisma.auditLog.findFirstOrThrow({ where: { action: 'git.push', actorId: owner.id } });
      expect(audit).toMatchObject({ actorType: 'SSH_KEY' });
      expect(audit.metadata).toMatchObject({ transport: 'ssh', credential: 'ssh_key', refs: [{ ref: 'refs/heads/main', newOid: first }] });
    });

    it('clones from the SSH address the API shows (ADR-040 §13)', async () => {
      const repo = (await (await session(owner)).get(`/api/v1/repos/${ns}/app`).expect(200)).body;
      expect(repo.cloneUrls.ssh).toBe(`ssh://git@git.example.test:2222/${ns}/app.git`);
      const target = join(dir, `from-api-${Date.now()}`);
      expect((await sshGit(['clone', '-q', repo.cloneUrls.ssh, target], ownerKey)).code).toBe(0);
      expect(readFileSync(join(target, 'README.md'), 'utf8')).toBe('# ssh\n');
    });

    it.each(['0', '2'])('clones with protocol v%s, also with the scp-like address', async (version) => {
      for (const remote of [url(), `git@127.0.0.1:${ns}/app.git`]) {
        const target = join(dir, `clone-${version}-${Math.random().toString(36).slice(2)}`);
        await gitOk(['-c', 'ssh.variant=ssh', '-c', `protocol.version=${version}`, 'clone', '-q', remote, target], {
          env: { GIT_SSH: fakeSsh, FAKE_SSH_FINGERPRINT: ownerKey.fingerprint },
        });
        expect(readFileSync(join(target, 'README.md'), 'utf8')).toBe('# ssh\n');
      }
    });

    it('uses protocol v2 when the client asks for it', async () => {
      const res = await sshGit(['-c', 'protocol.version=2', 'ls-remote', url()], ownerKey, { env: { GIT_TRACE_PACKET: '1' } });
      expect(res.code).toBe(0);
      expect(res.stderr).toContain('version 2');
      expect(res.stdout).toContain(`${first}\trefs/heads/main`);
    });

    it('fetches what was pushed later', async () => {
      const target = join(dir, `fetch-${Date.now()}`);
      await gitOk(['-c', 'ssh.variant=ssh', 'clone', '-q', url(), target], { env: { GIT_SSH: fakeSsh, FAKE_SSH_FINGERPRINT: ownerKey.fingerprint } });
      const second = await work.commit('b.txt', 'b');
      expect((await sshGit(['push', url(), 'main'], ownerKey, { cwd: work.dir })).code).toBe(0);
      expect((await sshGit(['fetch', '-q', 'origin'], ownerKey, { cwd: target })).code).toBe(0);
      expect(await gitOk(['rev-parse', 'origin/main'], { cwd: target })).toBe(second);
    });
  });

  describe('access (E2, E4, E5)', () => {
    it('a REPORTER clones but cannot push; a stranger sees no repository', async () => {
      const reporter = await createUser(t);
      await (await session(owner)).post(`/api/v1/repos/${ns}/app/collaborators`, { username: reporter.username, role: 'REPORTER' }).expect(201);
      const key = await addKey(reporter);
      const target = join(dir, `rep-${Date.now()}`);
      expect((await sshGit(['clone', '-q', url(), target], key)).code).toBe(0);
      await gitOk(['commit', '-q', '--allow-empty', '-m', 'x'], { cwd: target });
      const push = await sshGit(['push', 'origin', 'HEAD:main'], key, { cwd: target });
      expect(push.code).not.toBe(0);
      expect(push.stderr).toContain('Tayyar: Permission denied.');

      const strangerKey = await addKey(await createUser(t));
      const hidden = await sshGit(['ls-remote', url()], strangerKey);
      const missing = await sshGit(['ls-remote', url('missing')], strangerKey);
      expect(hidden.stderr).toContain('Tayyar: Repository not found.');
      expect(missing.stderr).toContain('Tayyar: Repository not found.');
    });

    it('an unknown key and a suspended user cannot log in', async () => {
      const unknown = generateKey(dir);
      const res = await sshGit(['ls-remote', url()], unknown);
      expect(res.code).not.toBe(0);
      expect(res.stderr).toContain('Permission denied (publickey)');

      const user = await createUser(t);
      await (await session(owner)).post(`/api/v1/repos/${ns}/app/collaborators`, { username: user.username, role: 'DEVELOPER' }).expect(201);
      const key = await addKey(user);
      expect((await sshGit(['ls-remote', url()], key)).code).toBe(0);
      await t.prisma.user.update({ where: { id: user.id }, data: { status: 'SUSPENDED' } });
      expect((await sshGit(['ls-remote', url()], key)).stderr).toContain('Permission denied (publickey)');
    });

    it('runs the platform hooks for SSH pushes too', async () => {
      const developer = await createUser(t);
      await (await session(owner)).post(`/api/v1/repos/${ns}/app/collaborators`, { username: developer.username, role: 'DEVELOPER' }).expect(201);
      const key = await addKey(developer);
      const target = join(dir, `dev-${Date.now()}`);
      expect((await sshGit(['clone', '-q', url(), target], key)).code).toBe(0);
      await gitOk(['tag', 'v-ssh'], { cwd: target });
      const push = await sshGit(['push', 'origin', 'v-ssh'], key, { cwd: target });
      expect(push.code).not.toBe(0);
      expect(push.stderr).toContain('refs/tags/v-ssh: creating, moving or deleting tags needs the Maintainer role.');

      // tayyar-serve forces the platform hooks even if the repository config points elsewhere.
      const repo = await t.prisma.repository.findFirstOrThrow({ where: { slug: 'app', namespace: { path: ns } } });
      const gitDir = t.app.get(RepoStorage).pathFor(repo.id);
      const elsewhere = join(t.gitRoot, 'tmp', 'no-hooks-ssh');
      mkdirSync(elsewhere, { recursive: true });
      gitSync(gitDir, ['config', 'core.hooksPath', elsewhere]);
      try {
        const bypass = await sshGit(['push', 'origin', 'v-ssh'], key, { cwd: target });
        expect(bypass.code).not.toBe(0);
        expect(bypass.stderr).toContain('needs the Maintainer role');
      } finally {
        gitSync(gitDir, ['config', 'core.hooksPath', join(t.gitRoot, 'hooks')]);
      }
      expect((await sshGit(['push', '-q', 'origin', 'HEAD:refs/heads/dev-branch'], key, { cwd: target })).code).toBe(0);
    });
  });

  describe('branch protection over SSH (ADR-043 §4, G2)', () => {
    it('the same rules refuse a direct push, a force push and a deletion over SSH', async () => {
      const s = await session(owner);
      await s.post(`/api/v1/repos/${ns}`, { slug: 'guarded' }).expect(201);
      const w = await workdir();
      const base = await w.commit('README.md', '# guarded\n');
      expect((await sshGit(['push', url('guarded'), 'main', 'main:release/1'], ownerKey, { cwd: w.dir })).code).toBe(0);
      await s.post(`/api/v1/repos/${ns}/guarded/branch-protections`, { pattern: 'main' }).expect(201);
      await s.post(`/api/v1/repos/${ns}/guarded/branch-protections`, { pattern: 'release/*' }).expect(201);

      await w.commit('direct.txt', 'direct');
      let res = await sshGit(['push', url('guarded'), 'main'], ownerKey, { cwd: w.dir });
      expect(res.code).not.toBe(0);
      expect(res.stderr).toContain('remote: Tayyar: refs/heads/main: protected branch, changes must go through a pull request.');
      await gitOk(['reset', '-q', '--hard', base], { cwd: w.dir });
      await gitOk(['commit', '-q', '--amend', '-m', 'rewritten'], { cwd: w.dir });
      res = await sshGit(['push', url('guarded'), '+main'], ownerKey, { cwd: w.dir });
      expect(res.stderr).toContain('refs/heads/main: protected branch, force push is not allowed.');
      res = await sshGit(['push', url('guarded'), ':release/1'], ownerKey, { cwd: w.dir });
      expect(res.stderr).toContain('refs/heads/release/1: protected branch, it cannot be deleted.');

      const refs = (await s.get(`/api/v1/repos/${ns}/guarded/refs`).expect(200)).body;
      expect(refs.branches).toEqual(expect.arrayContaining([{ name: 'main', oid: base }, { name: 'release/1', oid: base }]));
      const rejected = await t.prisma.auditLog.findFirstOrThrow({ where: { action: 'git.push.rejected', actorId: owner.id }, orderBy: { seq: 'desc' } });
      expect(rejected).toMatchObject({ actorType: 'SSH_KEY' });
      expect(rejected.metadata).toMatchObject({ transport: 'ssh', reason: 'branch_protection' });
    });
  });

  describe('the forced command (E7)', () => {
    let keyId: string;

    beforeAll(async () => {
      keyId = (await t.prisma.sshKey.findUniqueOrThrow({ where: { fingerprintSha256: ownerKey.fingerprint } })).id;
    });

    it('serves only git upload-pack and receive-pack; nothing reaches a shell', async () => {
      const marker = join(dir, 'pwned');
      for (const command of [
        `git-upload-archive '${ns}/app.git'`,
        `git-upload-pack '${ns}/app.git'; touch ${marker}`,
        `git-upload-pack '$(touch ${marker})'`,
        `git-upload-pack '${ns}/app.git' && touch ${marker}`,
        `touch ${marker}`,
        `git-upload-pack --upload-pack='touch ${marker}' '${ns}/app.git'`,
        `git-upload-pack '-oProxyCommand=touch ${marker}'`,
        'scp -t /tmp',
      ]) {
        const res = await serve(keyId, command);
        expect(res.code).not.toBe(0);
        expect(res.stderr).toMatch(/^Tayyar: (only git clone, fetch and push are supported over SSH\.|Repository not found\.)\n$/);
      }
      expect(existsSync(marker)).toBe(false);
    });

    it('refuses hostile repository paths', async () => {
      for (const path of ['../../etc', `/${ns}/../${ns}/app.git`, `${ns}/app.git/..`, '/etc/passwd', `${t.gitRoot}/repositories`]) {
        const res = await serve(keyId, `git-upload-pack '${path}'`);
        expect(res.stderr).toBe('Tayyar: Repository not found.\n');
      }
    });

    it('explains that there is no shell, refuses a bad key id, fails closed without the API', async () => {
      expect((await serve(keyId, undefined)).stderr).toBe('Tayyar: you have authenticated successfully, but interactive shells are not available.\n');
      expect((await serve('../../x', `git-upload-pack '${ns}/app.git'`)).stderr).toBe('Tayyar: access denied.\n');
      const down = join(dir, 'down.json');
      writeFileSync(down, JSON.stringify({ ...JSON.parse(readFileSync(config, 'utf8')), internalApi: 'http://127.0.0.1:9' }));
      const res = await serve(keyId, `git-upload-pack '${ns}/app.git'`, down);
      expect(res.code).not.toBe(0);
      expect(res.stderr).toBe('Tayyar: the platform is temporarily unavailable, please try again.\n');
      const wrongToken = join(dir, 'wrong.json');
      writeFileSync(wrongToken, JSON.stringify({ ...JSON.parse(readFileSync(config, 'utf8')), token: 'w'.repeat(40) }));
      expect((await serve(keyId, `git-upload-pack '${ns}/app.git'`, wrongToken)).stderr).toBe(
        'Tayyar: the platform is temporarily unavailable, please try again.\n',
      );
    });
  });
});
