import { SshKeySchema } from '@tayyar/shared';
import { randomBytes } from 'node:crypto';
import { mkdtempSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import request from 'supertest';
import type { User } from '../src/generated/prisma/client.js';
import { activeSession, as, createTestApp, createUser, type TestApp } from './helpers/app.js';
import { generateKey } from './helpers/ssh-key.js';

const SSH_TOKEN = 'e2e-ssh-internal-token-0123456789abcdef';

/** An Ed25519 public key line without ssh-keygen (for bulk tests). */
function randomEd25519(): string {
  const field = (data: Buffer) => Buffer.concat([Buffer.from([0, 0, 0, data.length]), data]);
  return `ssh-ed25519 ${Buffer.concat([field(Buffer.from('ssh-ed25519')), field(randomBytes(32))]).toString('base64')}`;
}

/**
 * SSH keys (PHASE_5 plan E9) and the internal SSH endpoints git-ssh uses
 * (E4, E8): key lookup for AuthorizedKeysCommand and per-command authorization.
 */
describe('SSH keys (e2e)', () => {
  let t: TestApp;
  let dir: string;
  let owner: User;
  let o: ReturnType<typeof as>;

  const session = async (user: User) => as(t, await activeSession(t, user));
  const internal = () => request(t.internal!.getHttpServer());
  const bearer = `Bearer ${SSH_TOKEN}`;

  beforeAll(async () => {
    t = await createTestApp({ GIT_SSH_INTERNAL_TOKEN: SSH_TOKEN }, false, { internal: true });
    dir = mkdtempSync(join(tmpdir(), 'tayyar-e2e-ssh-'));
    owner = await createUser(t);
    await t.prisma.namespace.create({ data: { path: owner.username, kind: 'USER', userId: owner.id } });
    o = await session(owner);
    await o.post(`/api/v1/repos/${owner.username}`, { slug: 'app' }).expect(201);
  });

  afterAll(async () => {
    await t.close();
  });

  describe('managing keys (E9)', () => {
    it('adds, lists and removes a key; both are audited', async () => {
      const key = generateKey(dir);
      const added = SshKeySchema.parse((await o.post('/api/v1/user/ssh-keys', { title: 'Laptop', key: key.pub }).expect(201)).body);
      expect(added).toMatchObject({ title: 'Laptop', keyType: 'ssh-ed25519', bits: null, fingerprint: key.fingerprint, lastUsedAt: null });
      const list = (await o.get('/api/v1/user/ssh-keys').expect(200)).body;
      expect(list.map((k: { id: string }) => k.id)).toContain(added.id);
      const row = await t.prisma.sshKey.findUniqueOrThrow({ where: { id: added.id } });
      expect(row.publicKey).toBe(key.pub.split(' ').slice(0, 2).join(' '));

      await o.delete(`/api/v1/user/ssh-keys/${added.id}`).expect(204);
      await o.delete(`/api/v1/user/ssh-keys/${added.id}`).expect(404);
      const actions = (await t.prisma.auditLog.findMany({ where: { targetId: added.id }, orderBy: { seq: 'asc' } })).map((a) => a.action);
      expect(actions).toEqual(['ssh_key.added', 'ssh_key.removed']);
    });

    it('refuses invalid, unsupported and short keys with stable codes', async () => {
      const cases: Array<[string, string]> = [
        ['ssh-ed25519 AAAAC3NzaC1lZDI1NTE5', 'ssh_key_invalid'],
        ['not a key', 'ssh_key_unsupported_type'],
        [`ssh-dss ${randomBytes(40).toString('base64')}`, 'ssh_key_unsupported_type'],
        [readFileSync(generateKey(dir).file, 'utf8'), 'ssh_key_invalid'],
      ];
      const modulus = Buffer.concat([Buffer.from([0, 0, 0, 0x81, 0x00, 0xc0]), randomBytes(127)]);
      const rsa = Buffer.concat([Buffer.from([0, 0, 0, 7]), Buffer.from('ssh-rsa'), Buffer.from([0, 0, 0, 3, 1, 0, 1]), modulus]);
      cases.push([`ssh-rsa ${rsa.toString('base64')}`, 'ssh_key_rsa_too_short']);
      for (const [key, code] of cases) {
        const res = await o.post('/api/v1/user/ssh-keys', { title: 'x', key }).expect(400);
        expect(res.body.message).toBe(code);
      }
      await o.post('/api/v1/user/ssh-keys', { title: '', key: randomEd25519() }).expect(400);
    });

    it('a key belongs to one account', async () => {
      const key = generateKey(dir);
      await o.post('/api/v1/user/ssh-keys', { title: 'a', key: key.pub }).expect(201);
      expect((await o.post('/api/v1/user/ssh-keys', { title: 'b', key: key.pub }).expect(409)).body.message).toBe('ssh_key_exists');
      const other = await session(await createUser(t));
      await other.post('/api/v1/user/ssh-keys', { title: 'c', key: key.pub }).expect(409);
    });

    it('caps keys per account at 50', async () => {
      const user = await createUser(t);
      const s = await session(user);
      for (let i = 0; i < 50; i++) await s.post('/api/v1/user/ssh-keys', { title: `k${i}`, key: randomEd25519() }).expect(201);
      expect((await s.post('/api/v1/user/ssh-keys', { title: 'one more', key: randomEd25519() }).expect(409)).body.message).toBe('too_many_ssh_keys');
    });

    it('needs a session: a PAT cannot list or add keys, another user cannot remove them', async () => {
      const token = (await o.post('/api/v1/auth/tokens', { name: 'x', scopes: ['api:write'], expiresInDays: 1 }).expect(201)).body.token;
      await request(t.http).get('/api/v1/user/ssh-keys').set('Authorization', `Bearer ${token}`).expect(401);
      const mine = (await o.post('/api/v1/user/ssh-keys', { title: 'mine', key: randomEd25519() }).expect(201)).body;
      const other = await session(await createUser(t));
      await other.delete(`/api/v1/user/ssh-keys/${mine.id}`).expect(404);
      await request(t.http).get('/api/v1/user/ssh-keys').expect(401);
    });
  });

  describe('internal endpoints for git-ssh (E4, E8)', () => {
    let key: ReturnType<typeof generateKey>;
    let keyId: string;

    beforeAll(async () => {
      key = generateKey(dir);
      keyId = (await o.post('/api/v1/user/ssh-keys', { title: 'git', key: key.pub }).expect(201)).body.id;
    });

    it('exist only on the internal listener and need the shared token', async () => {
      await request(t.http).get('/internal/ssh/keys').query({ fingerprint: key.fingerprint }).set('Authorization', bearer).expect(404);
      await internal().get('/internal/ssh/keys').query({ fingerprint: key.fingerprint }).expect(401);
      await internal().get('/internal/ssh/keys').query({ fingerprint: key.fingerprint }).set('Authorization', 'Bearer wrong').expect(401);
      await internal().post('/internal/ssh/authorize').send({ keyId, service: 'git-upload-pack', path: 'x/y.git' }).expect(401);
    });

    it('looks keys up by fingerprint', async () => {
      const res = await internal().get('/internal/ssh/keys').query({ fingerprint: key.fingerprint }).set('Authorization', bearer).expect(200);
      expect(res.body).toEqual({ keyId, publicKey: key.pub.split(' ').slice(0, 2).join(' ') });
      for (const fingerprint of ['SHA256:unknownunknownunknownunknownunknownunknown12', 'MD5:aa', '']) {
        await internal().get('/internal/ssh/keys').query({ fingerprint }).set('Authorization', bearer).expect(404);
      }
    });

    it('authorizes per service and repository; the hook token only for pushes', async () => {
      const auth = (body: object) => internal().post('/internal/ssh/authorize').set('Authorization', bearer).send(body).expect(200);
      for (const path of [`${owner.username}/app.git`, `/${owner.username}/app.git`, `${owner.username}/app`, `/${owner.username.toUpperCase()}/APP.git`]) {
        const read = (await auth({ keyId, service: 'git-upload-pack', path })).body;
        expect(read).toMatchObject({ allowed: true, hookToken: '' });
        expect(read.repositoryPath).toMatch(/^repositories\/[0-9a-f]{2}\/[0-9a-f]{2}\/[0-9a-f-]{36}\.git$/);
      }
      const push = (await auth({ keyId, service: 'git-receive-pack', path: `${owner.username}/app.git`, clientIp: '10.1.2.3' })).body;
      expect(push.allowed).toBe(true);
      expect(push.hookToken.split('.')).toHaveLength(2);
      expect((await t.prisma.sshKey.findUniqueOrThrow({ where: { id: keyId } })).lastUsedAt).not.toBeNull();
    });

    it('answers hidden and missing repositories alike, refuses pushes without permission and audits them', async () => {
      const reporter = await createUser(t);
      await o.post(`/api/v1/repos/${owner.username}/app/collaborators`, { username: reporter.username, role: 'REPORTER' }).expect(201);
      const rs = await session(reporter);
      const rkey = (await rs.post('/api/v1/user/ssh-keys', { title: 'r', key: randomEd25519() }).expect(201)).body.id;
      const stranger = await session(await createUser(t));
      const skey = (await stranger.post('/api/v1/user/ssh-keys', { title: 's', key: randomEd25519() }).expect(201)).body.id;
      const auth = (body: object) => internal().post('/internal/ssh/authorize').set('Authorization', bearer).send(body).expect(200);

      expect((await auth({ keyId: rkey, service: 'git-upload-pack', path: `${owner.username}/app.git` })).body.allowed).toBe(true);
      expect((await auth({ keyId: rkey, service: 'git-receive-pack', path: `${owner.username}/app.git`, clientIp: '10.9.8.7' })).body).toEqual({
        allowed: false,
        message: 'Permission denied.',
      });
      const audit = await t.prisma.auditLog.findFirstOrThrow({ where: { action: 'git.push.rejected', actorId: reporter.id } });
      expect(audit).toMatchObject({ actorType: 'SSH_KEY', ip: '10.9.8.7' });
      expect(audit.metadata).toMatchObject({ transport: 'ssh', credential: 'ssh_key' });

      const hidden = (await auth({ keyId: skey, service: 'git-upload-pack', path: `${owner.username}/app.git` })).body;
      const missing = (await auth({ keyId: skey, service: 'git-upload-pack', path: `${owner.username}/nope.git` })).body;
      expect(hidden).toEqual({ allowed: false, message: 'Repository not found.' });
      expect(missing).toEqual(hidden);
    });

    it('refuses hostile paths and bad requests', async () => {
      const auth = (body: object) => internal().post('/internal/ssh/authorize').set('Authorization', bearer).send(body);
      for (const path of ['../../etc/passwd', `${owner.username}/../app.git`, `--upload-pack=x/app.git`, `${owner.username}/app.git/../x`, '/', `${owner.username}`, `-x/app.git`, `${owner.username}/app.git;id`]) {
        expect((await auth({ keyId, service: 'git-upload-pack', path }).expect(200)).body).toEqual({ allowed: false, message: 'Repository not found.' });
      }
      await auth({ keyId, service: 'git-upload-archive', path: `${owner.username}/app.git` }).expect(400);
      await auth({ keyId: 'not-a-uuid', service: 'git-upload-pack', path: 'x/y' }).expect(400);
    });

    it('a suspended user is refused at once (E4)', async () => {
      const user = await createUser(t);
      await o.post(`/api/v1/repos/${owner.username}/app/collaborators`, { username: user.username, role: 'DEVELOPER' }).expect(201);
      const k = generateKey(dir);
      const id = (await (await session(user)).post('/api/v1/user/ssh-keys', { title: 'u', key: k.pub }).expect(201)).body.id;
      const lookup = () => internal().get('/internal/ssh/keys').query({ fingerprint: k.fingerprint }).set('Authorization', bearer);
      await lookup().expect(200);
      await t.prisma.user.update({ where: { id: user.id }, data: { status: 'SUSPENDED' } });
      await lookup().expect(404);
      const res = await internal().post('/internal/ssh/authorize').set('Authorization', bearer).send({ keyId: id, service: 'git-upload-pack', path: `${owner.username}/app.git` }).expect(200);
      expect(res.body).toEqual({ allowed: false, message: 'Access denied.' });
    });
  });
});

describe('internal SSH endpoints without a configured token (e2e)', () => {
  it('refuse every call', async () => {
    const t = await createTestApp({ GIT_SSH_INTERNAL_TOKEN: undefined }, false, { internal: true });
    try {
      await request(t.internal!.getHttpServer()).get('/internal/ssh/keys').query({ fingerprint: 'x' }).set('Authorization', 'Bearer ').expect(401);
      await request(t.internal!.getHttpServer()).get('/internal/ssh/keys').query({ fingerprint: 'x' }).set('Authorization', 'Bearer undefined').expect(401);
    } finally {
      await t.close();
    }
  });
});
