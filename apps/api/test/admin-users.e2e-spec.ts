import { randomBytes } from 'node:crypto';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import request from 'supertest';
import { AuditLogPageSchema, CreateUserResponseSchema, DELETED_USER_DISPLAY_NAMES, UserListSchema } from '@tayyar/shared';
import type { SystemRole, User } from '../src/generated/prisma/client.js';
import {
  ORIGIN,
  PASSWORD,
  activeSession,
  as,
  completeReset,
  cookie,
  createTestApp,
  createUser,
  login,
  signIn,
  tokenFromLink,
  type TestApp,
} from './helpers/app.js';
import { generateKey } from './helpers/ssh-key.js';
import { SshGatewayService } from '../src/modules/git-transport/ssh-gateway.service.js';

const USERS = '/api/v1/admin/users';
const NEW_PASSWORD = 'yeşil tramvay öğlen geçer';

/**
 * Admin user operations, activation/reset links, suspension
 * (P2-09, P2-10 reset part; acceptance tests A7, A10, A11).
 */
describe('Admin user management (e2e)', () => {
  let t: TestApp;
  let admin: User;
  let adminAs: ReturnType<typeof as>;

  beforeAll(async () => {
    t = await createTestApp();
    admin = await createUser(t, { role: 'ADMIN' });
    adminAs = as(t, await activeSession(t, admin));
  });

  afterAll(async () => {
    await t.close();
  });

  afterEach(() => {
    t.clock.offsetMs = 0;
  });

  const newUserBody = (role: SystemRole = 'USER') => {
    const s = randomBytes(4).toString('hex');
    return { username: `n-${s}`, email: `N-${s}@Example.invalid`, displayName: `New ${s}`, systemRole: role };
  };

  async function createViaApi(role: SystemRole = 'USER') {
    const res = await adminAs.post(USERS, newUserBody(role)).expect(201);
    return CreateUserResponseSchema.parse(res.body);
  }

  describe('authorization (A11)', () => {
    it('no session: 401 everywhere', async () => {
      await request(t.http).get(USERS).expect(401);
      await request(t.http).post(USERS).set('Origin', ORIGIN).send(newUserBody()).expect(401);
      const target = await createUser(t);
      await request(t.http).post(`${USERS}/${target.id}/password-reset`).set('Origin', ORIGIN).expect(401);
    });

    it.each(['USER', 'PROJECT_MANAGER', 'AUDITOR'] as const)('%s gets 403 on every admin user route', async (role) => {
      const caller = as(t, await activeSession(t, await createUser(t, { role })));
      const target = await createUser(t);
      for (const res of [
        await caller.get(USERS),
        await caller.post(USERS, newUserBody()),
        await caller.post(`${USERS}/${target.id}/password-reset`),
        await caller.post(`${USERS}/${target.id}/suspend`),
        await caller.post(`${USERS}/${target.id}/role`, { systemRole: 'ADMIN' }),
      ]) {
        expect(res.status).toBe(403);
        expect(res.body.message).toBe('insufficient_role');
      }
      const after = await t.prisma.user.findUniqueOrThrow({ where: { id: target.id } });
      expect(after).toMatchObject({ status: 'ACTIVE', systemRole: 'USER' });
      await expect(t.prisma.passwordResetToken.count({ where: { userId: target.id } })).resolves.toBe(0);
    });

    it('an ADMIN who has not set up MFA cannot use admin routes', async () => {
      const fresh = await createUser(t, { role: 'ADMIN' });
      const res = await login(t, fresh.username).expect(200);
      expect(res.body.status).toBe('MFA_ENROLLMENT_REQUIRED');
      const token = res.headers['set-cookie']![0]!.split(';')[0]!.split('=')[1]!;
      const denied = await request(t.http).get(USERS).set('Cookie', cookie(token)).expect(403);
      expect(denied.body.message).toBe('mfa_enrollment_required');
    });

    it('admin routes need the CSRF token', async () => {
      const s = await activeSession(t, admin);
      await request(t.http).post(USERS).set('Origin', ORIGIN).set('Cookie', cookie(s.token)).send(newUserBody()).expect(403);
    });

    it('an ADMIN cannot reset, suspend or demote themselves', async () => {
      for (const path of ['password-reset', 'suspend']) {
        const res = await adminAs.post(`${USERS}/${admin.id}/${path}`).expect(403);
        expect(res.body.message).toBe('self_action_not_allowed');
      }
      await adminAs.post(`${USERS}/${admin.id}/role`, { systemRole: 'USER' }).expect(403);
    });
  });

  describe('create user', () => {
    it('creates the user without a password, their namespace and a one-time activation link', async () => {
      const body = newUserBody();
      const res = await adminAs.post(USERS, body).expect(201);
      const { user, link } = CreateUserResponseSchema.parse(res.body);
      expect(user).toMatchObject({
        username: body.username,
        email: body.email.toLowerCase(),
        activated: false,
        mfaEnabled: false,
        systemRole: 'USER',
      });
      expect(link.purpose).toBe('ACTIVATION');
      // No SMTP in this app: the link is shown to the admin (ADR-053).
      expect(link.emailedTo).toBeNull();
      expect(link.url).toMatch(new RegExp(`^${ORIGIN}/setup-password#token=[A-Za-z0-9_-]{43}$`));
      const row = await t.prisma.user.findUniqueOrThrow({ where: { id: user.id }, include: { namespace: true } });
      expect(row.passwordHash).toBeNull();
      expect(row.createdById).toBe(admin.id);
      expect(row.namespace).toMatchObject({ path: body.username, kind: 'USER' });

      const token = tokenFromLink(link.url);
      const audit = await t.prisma.auditLog.findMany({ where: { targetId: user.id } });
      expect(audit.map((a) => a.action).sort()).toEqual(['auth.activation_issued', 'user.created']);
      expect(JSON.stringify(audit.map((a) => a.metadata))).not.toContain(token);
      const stored = await t.prisma.passwordResetToken.findFirstOrThrow({ where: { userId: user.id } });
      expect(Buffer.from(stored.tokenHash).toString('base64url')).not.toBe(token);
    });

    it('cannot log in before activation', async () => {
      const { user } = await createViaApi();
      await login(t, user.username).expect(401);
    });

    it('rejects duplicate names and e-mails (409), reserved/invalid names and unknown fields (400)', async () => {
      const { user } = await createViaApi();
      const taken = await adminAs.post(USERS, { ...newUserBody(), username: user.username }).expect(409);
      expect(taken.body.message).toBe('username_taken');
      const mail = await adminAs.post(USERS, { ...newUserBody(), email: user.email.toUpperCase() }).expect(409);
      expect(mail.body.message).toBe('email_taken');
      await adminAs.post(USERS, { ...newUserBody(), username: 'admin' }).expect(400);
      await adminAs.post(USERS, { ...newUserBody(), username: 'a--b' }).expect(400);
      await adminAs.post(USERS, { ...newUserBody(), passwordHash: 'x' }).expect(400);
      await adminAs.post(USERS, { ...newUserBody(), systemRole: 'ROOT' }).expect(400);
    });

    it('lists and searches users', async () => {
      const { user } = await createViaApi();
      const res = await adminAs.get(`${USERS}?q=${user.username}`).expect(200);
      expect(res.body.items).toHaveLength(1);
      expect(res.body.items[0]).toMatchObject({ id: user.id, activated: false });
      expect(JSON.stringify(res.body)).not.toMatch(/passwordHash|\$argon2/);
    });

    it('filters by status and counts each filter for the search (ADR-055 §3)', async () => {
      const tag = `flt${Date.now().toString(36)}`;
      const make = async (n: string) =>
        CreateUserResponseSchema.parse((await adminAs.post(USERS, { ...newUserBody(), username: `${tag}-${n}`, email: `${tag}-${n}@example.test` }).expect(201)).body).user;
      const invited = await make('a');
      const activeUser = await make('b');
      await completeReset(t, tokenFromLink((await adminAs.post(`${USERS}/${activeUser.id}/password-reset`, { delivery: 'link' }).expect(201)).body.url), NEW_PASSWORD).expect(204);
      const gone = await make('c');
      await adminAs.post(`${USERS}/${gone.id}/suspend`, {}).expect(200);

      const all = (await adminAs.get(`${USERS}?q=${tag}`).expect(200)).body;
      expect(all.counts).toEqual({ all: 3, active: 1, invited: 1, suspended: 1 });
      const ids = async (status: string) => (await adminAs.get(`${USERS}?q=${tag}&status=${status}`).expect(200)).body.items.map((u: { id: string }) => u.id);
      expect(await ids('active')).toEqual([activeUser.id]);
      expect(await ids('invited')).toEqual([invited.id]);
      expect(await ids('suspended')).toEqual([gone.id]);
      await adminAs.get(`${USERS}?status=deleted`).expect(400);
    });
  });

  describe('activation and reset links (A10)', () => {
    it('activation sets the password once; the link cannot be reused', async () => {
      const { user, link } = await createViaApi();
      const token = tokenFromLink(link.url);
      await completeReset(t, token, NEW_PASSWORD).expect(204);
      await login(t, user.username, NEW_PASSWORD).expect(200);
      const again = await completeReset(t, token, 'another long passphrase 2').expect(400);
      expect(again.body.message).toBe('invalid_or_expired_token');
      await login(t, user.username, NEW_PASSWORD).expect(200);
      const audit = await t.prisma.auditLog.findFirstOrThrow({ where: { action: 'auth.password.reset', targetId: user.id } });
      expect(audit.metadata).toMatchObject({ purpose: 'ACTIVATION' });
    });

    it('two concurrent uses of one link: exactly one succeeds', async () => {
      const { link } = await createViaApi();
      const token = tokenFromLink(link.url);
      const results = await Promise.all([
        completeReset(t, token, 'birinci uzun parola cümlesi'),
        completeReset(t, token, 'ikinci uzun parola cümlesi'),
      ]);
      expect(results.map((r) => r.status).sort((a, b) => a - b)).toEqual([204, 400]);
    });

    it('a policy violation does not burn the link', async () => {
      const { user, link } = await createViaApi();
      const token = tokenFromLink(link.url);
      const bad = await completeReset(t, token, `${user.username}-${user.username}`).expect(400);
      expect(bad.body.message).toBe('password_policy');
      expect(bad.body.problems).toContain('contains_username');
      await completeReset(t, token, 'kısa').expect(400);
      await completeReset(t, token, NEW_PASSWORD).expect(204);
    });

    it('unknown, forged and expired tokens get the same answer', async () => {
      const { link } = await createViaApi();
      t.clock.advance(24 * 3_600_000 + 1000);
      const expired = await completeReset(t, tokenFromLink(link.url), NEW_PASSWORD).expect(400);
      const forged = await completeReset(t, randomBytes(32).toString('base64url'), NEW_PASSWORD).expect(400);
      expect(expired.body).toEqual(forged.body);
    });

    it('reset: a new link revokes the previous one and the reset ends all sessions', async () => {
      const user = await createUser(t);
      const session = await signIn(t, user);
      const first = await adminAs.post(`${USERS}/${user.id}/password-reset`).expect(201);
      const second = await adminAs.post(`${USERS}/${user.id}/password-reset`).expect(201);
      expect(second.body.purpose).toBe('RESET');
      await completeReset(t, tokenFromLink(first.body.url), NEW_PASSWORD).expect(400);
      await completeReset(t, tokenFromLink(second.body.url), NEW_PASSWORD).expect(204);
      await as(t, session).get('/api/v1/auth/session').expect(401);
      await login(t, user.username, PASSWORD).expect(401);
      await login(t, user.username, NEW_PASSWORD).expect(200);
    });

    it('a link of a suspended user does not work', async () => {
      const { user, link } = await createViaApi();
      await adminAs.post(`${USERS}/${user.id}/suspend`, { reason: 'left the company' }).expect(200);
      await completeReset(t, tokenFromLink(link.url), NEW_PASSWORD).expect(400);
    });

    it('completing a reset needs an allowed Origin', async () => {
      const { link } = await createViaApi();
      await request(t.http)
        .post('/api/v1/auth/password/reset')
        .set('Origin', 'https://evil.example')
        .send({ token: tokenFromLink(link.url), newPassword: NEW_PASSWORD })
        .expect(403);
    });
  });

  describe('suspend, reactivate, role (A7)', () => {
    it('suspension ends sessions and PATs, deletes SSH keys and blocks login; reactivation does not revive them', async () => {
      const user = await createUser(t);
      const s1 = await signIn(t, user);
      const sshDir = mkdtempSync(join(tmpdir(), 'tayyar-suspend-'));
      const key = generateKey(sshDir);
      await as(t, s1).post('/api/v1/user/ssh-keys').send({ title: 'laptop', key: key.pub }).expect(201);
      const gateway = t.app.get(SshGatewayService);
      expect(await gateway.lookup(key.fingerprint)).not.toBeNull();
      const pat = await t.prisma.personalAccessToken.create({
        data: {
          userId: user.id,
          name: 'ci',
          tokenPrefix: 'tyrp_test',
          tokenHash: new Uint8Array(randomBytes(32)),
          scopes: ['api:read'],
          expiresAt: new Date(Date.now() + 86_400_000),
        },
      });
      const res = await adminAs.post(`${USERS}/${user.id}/suspend`, { reason: 'investigation' }).expect(200);
      expect(res.body.status).toBe('SUSPENDED');
      await as(t, s1).get('/api/v1/auth/session').expect(401);
      await login(t, user.username).expect(401);
      const patRow = await t.prisma.personalAccessToken.findUniqueOrThrow({ where: { id: pat.id } });
      expect(patRow.revokedAt).not.toBeNull();
      const audit = await t.prisma.auditLog.findFirstOrThrow({ where: { action: 'user.suspended', targetId: user.id } });
      expect(audit.metadata).toMatchObject({ reason: 'investigation', revokedSessions: 1, revokedPats: 1, deletedSshKeys: [key.fingerprint] });
      expect(await t.prisma.sshKey.count({ where: { userId: user.id } })).toBe(0);
      expect(await gateway.lookup(key.fingerprint)).toBeNull();

      await adminAs.post(`${USERS}/${user.id}/reactivate`).expect(200);
      await as(t, s1).get('/api/v1/auth/session').expect(401);
      await login(t, user.username).expect(200);
      // ADR-057: a key added during a compromise does not come back with the account.
      expect(await gateway.lookup(key.fingerprint)).toBeNull();
      rmSync(sshDir, { recursive: true, force: true });
    });

    it('a role change ends the target’s sessions and is audited', async () => {
      const user = await createUser(t);
      const s = await signIn(t, user);
      const res = await adminAs.post(`${USERS}/${user.id}/role`, { systemRole: 'PROJECT_MANAGER' }).expect(200);
      expect(res.body.systemRole).toBe('PROJECT_MANAGER');
      await as(t, s).get('/api/v1/auth/session').expect(401);
      const audit = await t.prisma.auditLog.findFirstOrThrow({ where: { action: 'user.role_changed', targetId: user.id } });
      expect(audit.metadata).toEqual({ from: 'USER', to: 'PROJECT_MANAGER' });
      // promoted to ADMIN: next login must set up MFA first
      await adminAs.post(`${USERS}/${user.id}/role`, { systemRole: 'ADMIN' }).expect(200);
      expect((await login(t, user.username).expect(200)).body.status).toBe('MFA_ENROLLMENT_REQUIRED');
    });

    it('unknown user ids are 404, malformed ids 400', async () => {
      await adminAs.post(`${USERS}/00000000-0000-7000-8000-000000000000/suspend`).expect(404);
      await adminAs.post(`${USERS}/not-a-uuid/suspend`).expect(400);
    });
  });

  describe('set password and delete (ADR-077)', () => {
    const OTHER_PASSWORD = 'mavi bisiklet akşam döner';

    /** A user with a personal namespace, as the admin API creates them. */
    async function person(opts: Parameters<typeof createUser>[1] = {}) {
      const user = await createUser(t, opts);
      await t.prisma.namespace.create({ data: { path: user.username, kind: 'USER', userId: user.id } });
      return user;
    }

    it('only an ADMIN may use them, and not on themselves', async () => {
      const target = await person();
      const caller = as(t, await activeSession(t, await createUser(t, { role: 'PROJECT_MANAGER' })));
      expect((await caller.post(`${USERS}/${target.id}/password`, { password: NEW_PASSWORD })).status).toBe(403);
      expect((await caller.delete(`${USERS}/${target.id}`, { confirm: target.username })).status).toBe(403);
      for (const res of [
        await adminAs.post(`${USERS}/${admin.id}/password`, { password: NEW_PASSWORD }),
        await adminAs.delete(`${USERS}/${admin.id}`, { confirm: admin.username }),
      ]) {
        expect(res.status).toBe(403);
        expect(res.body.message).toBe('self_action_not_allowed');
      }
    });

    it('sets the password: policy applies, sessions and unused links end, PATs stay, audited without the password', async () => {
      const user = await person();
      const s = await signIn(t, user);
      const pending = await adminAs.post(`${USERS}/${user.id}/password-reset`, { delivery: 'link' }).expect(201);
      const pat = await t.prisma.personalAccessToken.create({
        data: { userId: user.id, name: 'ci', tokenPrefix: 'tyrp_test', tokenHash: new Uint8Array(randomBytes(32)), scopes: ['api:read'], expiresAt: new Date(Date.now() + 86_400_000) },
      });

      const weak = await adminAs.post(`${USERS}/${user.id}/password`, { password: 'kisa' }).expect(400);
      expect(weak.body).toMatchObject({ message: 'password_policy', problems: ['too_short'] });
      const named = await adminAs.post(`${USERS}/${user.id}/password`, { password: `${user.username}-uzun-parola` }).expect(400);
      expect(named.body.problems).toContain('contains_username');

      const res = await adminAs.post(`${USERS}/${user.id}/password`, { password: OTHER_PASSWORD }).expect(200);
      expect(res.body).toMatchObject({ id: user.id, activated: true });
      await as(t, s).get('/api/v1/auth/session').expect(401);
      await login(t, user.username, PASSWORD).expect(401);
      await login(t, user.username, OTHER_PASSWORD).expect(200);
      await completeReset(t, tokenFromLink(pending.body.url), NEW_PASSWORD).expect(400);
      expect((await t.prisma.personalAccessToken.findUniqueOrThrow({ where: { id: pat.id } })).revokedAt).toBeNull();

      const audit = await t.prisma.auditLog.findFirstOrThrow({ where: { action: 'auth.password.set_by_admin', targetId: user.id } });
      expect(audit.actorId).toBe(admin.id);
      expect(audit.metadata).toEqual({ activated: false, revokedSessions: 1 });
      expect(JSON.stringify(audit.metadata)).not.toContain(OTHER_PASSWORD);
    });

    it('setting the password of an invited user lets them sign in; a suspended user is refused', async () => {
      const { user } = await createViaApi();
      expect(user.activated).toBe(false);
      const res = await adminAs.post(`${USERS}/${user.id}/password`, { password: OTHER_PASSWORD }).expect(200);
      expect(res.body.activated).toBe(true);
      await login(t, user.username, OTHER_PASSWORD).expect(200);
      const audit = await t.prisma.auditLog.findFirstOrThrow({ where: { action: 'auth.password.set_by_admin', targetId: user.id } });
      expect(audit.metadata).toMatchObject({ activated: true });

      const suspended = await person({ status: 'SUSPENDED' });
      const refused = await adminAs.post(`${USERS}/${suspended.id}/password`, { password: OTHER_PASSWORD }).expect(409);
      expect(refused.body.message).toBe('user_not_active');
    });

    it('delete needs the user name typed back', async () => {
      const user = await person();
      const res = await adminAs.delete(`${USERS}/${user.id}`, { confirm: 'baska-biri' }).expect(400);
      expect(res.body.message).toBe('confirmation_mismatch');
      await expect(t.prisma.user.count({ where: { id: user.id } })).resolves.toBe(1);
    });

    it('removes a user who left no trace, with their namespace, memberships and credentials; the name is free again', async () => {
      const { user } = await createViaApi();
      const owner = await person();
      const creator = as(t, await activeSession(t, await createUser(t, { role: 'PROJECT_MANAGER' })));
      const slug = `p-${randomBytes(3).toString('hex')}`;
      await creator.post('/api/v1/projects', { slug, name: 'Silme projesi', ownerUsername: owner.username }).expect(201);
      await as(t, await activeSession(t, owner)).post(`/api/v1/projects/${slug}/members`, { username: user.username, role: 'DEVELOPER' }).expect(201);

      const res = await adminAs.delete(`${USERS}/${user.id}`, { confirm: user.username, reason: 'test hesabı' }).expect(200);
      expect(res.body).toEqual({ outcome: 'removed' });
      await expect(t.prisma.user.count({ where: { id: user.id } })).resolves.toBe(0);
      await expect(t.prisma.namespace.count({ where: { path: user.username } })).resolves.toBe(0);
      const audit = await t.prisma.auditLog.findFirstOrThrow({ where: { action: 'user.deleted', targetId: user.id } });
      expect(audit.metadata).toMatchObject({ username: user.username, outcome: 'removed', reason: 'test hesabı', removedProjectMemberships: 1 });
      // the name and the address can be used again
      await adminAs.post(USERS, { username: user.username, email: user.email, displayName: 'Yeni' }).expect(201);
    });

    it('anonymises a user who left a trace: no sign-in, no credentials, not listed, name stays reserved', async () => {
      const user = await person();
      const s = await signIn(t, user); // the login is an audit record of theirs
      const res = await adminAs.delete(`${USERS}/${user.id}`, { confirm: user.username }).expect(200);
      expect(res.body).toEqual({ outcome: 'anonymized' });

      const row = await t.prisma.user.findUniqueOrThrow({ where: { id: user.id } });
      expect(row).toMatchObject({ status: 'DEACTIVATED', displayName: DELETED_USER_DISPLAY_NAMES.tr, passwordHash: null });
      expect(row.username).toMatch(/^silinmis-[0-9a-f]{20}$/);
      expect(row.email).toBe(`${row.username}@deleted.invalid`);
      await as(t, s).get('/api/v1/auth/session').expect(401);
      await login(t, user.username, PASSWORD).expect(401);

      const list = UserListSchema.parse((await adminAs.get(`${USERS}?q=${row.username}`).expect(200)).body);
      expect(list.items).toHaveLength(0);
      // the old personal path is not given to anyone else (DATABASE_DESIGN §7)
      const clash = await adminAs.post(USERS, { username: user.username, email: `x-${user.email}`, displayName: 'Yeni' }).expect(409);
      expect(clash.body.message).toBe('username_taken');
      // the e-mail address is free again
      await adminAs.post(USERS, { username: `y-${randomBytes(3).toString('hex')}`, email: user.email, displayName: 'Yeni' }).expect(201);

      const audit = await t.prisma.auditLog.findFirstOrThrow({ where: { action: 'user.deleted', targetId: user.id } });
      expect(audit.metadata).toMatchObject({ username: user.username, outcome: 'anonymized', revokedSessions: 1 });
      // a second delete finds nothing
      await adminAs.delete(`${USERS}/${user.id}`, { confirm: row.username }).expect(404);
    });

    it('refuses while the user owns repositories or is the only active owner of a project', async () => {
      const owner = await person();
      const s = as(t, await activeSession(t, owner));
      await s.post(`/api/v1/repos/${owner.username}`, { slug: `r-${randomBytes(3).toString('hex')}` }).expect(201);
      const repoRes = await adminAs.delete(`${USERS}/${owner.id}`, { confirm: owner.username }).expect(409);
      expect(repoRes.body).toMatchObject({ message: 'user_has_repositories', count: 1 });

      const projectOwner = await person();
      const creator = as(t, await activeSession(t, await createUser(t, { role: 'PROJECT_MANAGER' })));
      const slug = `p-${randomBytes(3).toString('hex')}`;
      await creator.post('/api/v1/projects', { slug, name: 'Sahipli proje', ownerUsername: projectOwner.username }).expect(201);
      const ownerRes = await adminAs.delete(`${USERS}/${projectOwner.id}`, { confirm: projectOwner.username }).expect(409);
      expect(ownerRes.body).toMatchObject({ message: 'last_project_owner', project: slug });
      await expect(t.prisma.user.findUniqueOrThrow({ where: { id: projectOwner.id } })).resolves.toMatchObject({ status: 'ACTIVE' });
    });
  });

  describe('audit log access', () => {
    it('ADMIN and AUDITOR can read it page by page; others cannot', async () => {
      const auditor = as(t, await activeSession(t, await createUser(t, { role: 'AUDITOR' })));
      const first = AuditLogPageSchema.parse((await auditor.get('/api/v1/admin/audit-logs?limit=2').expect(200)).body);
      expect(first.items).toHaveLength(2);
      expect(BigInt(first.items[0]!.seq)).toBeGreaterThan(BigInt(first.items[1]!.seq));
      const second = AuditLogPageSchema.parse(
        (await adminAs.get(`/api/v1/admin/audit-logs?limit=2&before=${first.nextBefore}`).expect(200)).body,
      );
      expect(BigInt(second.items[0]!.seq)).toBeLessThan(BigInt(first.items[1]!.seq));
      for (const role of ['USER', 'PROJECT_MANAGER'] as const) {
        const caller = as(t, await activeSession(t, await createUser(t, { role })));
        await caller.get('/api/v1/admin/audit-logs').expect(403);
      }
    });
  });
});

describe('Password reset rate limit (e2e)', () => {
  it('allows 10 completions per hour per IP', async () => {
    const t = await createTestApp();
    try {
      const ip = '198.51.100.20';
      for (let i = 0; i < 10; i++) await completeReset(t, `forged-${i}`, NEW_PASSWORD, ip).expect(400);
      await completeReset(t, 'forged-x', NEW_PASSWORD, ip).expect(429);
    } finally {
      await t.close();
    }
  });
});
