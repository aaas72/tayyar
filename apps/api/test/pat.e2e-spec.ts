import request from 'supertest';
import { CreatePatResponseSchema } from '@tayyar/shared';
import type { User } from '../src/generated/prisma/client.js';
import {
  ORIGIN,
  activeSession,
  as,
  cookie,
  createTestApp,
  createUser,
  login,
  sessionToken,
  type TestApp,
} from './helpers/app.js';

const TOKENS = '/api/v1/auth/tokens';
const DAY = 86_400_000;

/** Personal access tokens (P2-12; acceptance tests A7 and A11, PAT parts). */
describe('Personal access tokens (e2e)', () => {
  let t: TestApp;

  beforeAll(async () => {
    t = await createTestApp();
  });

  afterAll(async () => {
    await t.close();
  });

  afterEach(() => {
    t.clock.offsetMs = 0;
  });

  const bearer = (token: string) => ({ Authorization: `Bearer ${token}` });
  const me = (token: string) => request(t.http).get('/api/v1/user').set(bearer(token));

  async function createPat(user: User, body: object = { name: 'ci', scopes: ['api:read'], expiresInDays: 30 }) {
    const s = as(t, await activeSession(t, user));
    const res = await s.post(TOKENS, body).expect(201);
    return { ...CreatePatResponseSchema.parse(res.body), session: s };
  }

  describe('management (session only)', () => {
    it('creates a token shown once; only its hash and prefix are stored', async () => {
      const user = await createUser(t);
      const { token, pat, session } = await createPat(user);
      expect(token).toMatch(/^tyrp_[0-9A-Za-z]{49}$/);
      expect(pat.prefix).toBe(token.slice(0, 13));
      const list = await session.get(TOKENS).expect(200);
      expect(list.body).toHaveLength(1);
      expect(JSON.stringify(list.body)).not.toContain(token);
      const row = await t.prisma.personalAccessToken.findUniqueOrThrow({ where: { id: pat.id } });
      expect(Buffer.from(row.tokenHash).toString()).not.toContain(token);
      const audit = await t.prisma.auditLog.findFirstOrThrow({ where: { action: 'pat.created', targetId: pat.id } });
      expect(JSON.stringify(audit.metadata)).not.toContain(token);
      expect(audit.metadata).toMatchObject({ prefix: pat.prefix, scopes: ['api:read'] });
    });

    it('requires an expiry of 1-365 days and known scopes', async () => {
      const s = as(t, await activeSession(t, await createUser(t)));
      for (const body of [
        { name: 'x', scopes: ['api:read'] },
        { name: 'x', scopes: ['api:read'], expiresInDays: 0 },
        { name: 'x', scopes: ['api:read'], expiresInDays: 366 },
        { name: 'x', scopes: ['admin'], expiresInDays: 30 },
        { name: 'x', scopes: [], expiresInDays: 30 },
        { name: 'x', scopes: ['api:read', 'api:read'], expiresInDays: 30 },
        { name: '', scopes: ['api:read'], expiresInDays: 30 },
      ]) {
        await s.post(TOKENS, body).expect(400);
      }
      await s.post(TOKENS, { name: 'year', scopes: ['api:write'], expiresInDays: 365 }).expect(201);
    });

    it('needs an ACTIVE session: an ADMIN in MFA enrollment cannot create tokens', async () => {
      const admin = await createUser(t, { role: 'ADMIN' });
      const res = await login(t, admin.username).expect(200);
      const token = sessionToken(res)!;
      const info = await request(t.http).get('/api/v1/auth/session').set('Cookie', cookie(token)).expect(200);
      await request(t.http)
        .post(TOKENS)
        .set('Origin', ORIGIN)
        .set('Cookie', cookie(token))
        .set('X-CSRF-Token', info.body.csrfToken)
        .send({ name: 'x', scopes: ['api:read'], expiresInDays: 1 })
        .expect(403);
    });

    it('revokes own tokens; other users’ token ids look unknown', async () => {
      const owner = await createUser(t);
      const { token, pat, session } = await createPat(owner);
      const intruder = as(t, await activeSession(t, await createUser(t)));
      await intruder.delete(`${TOKENS}/${pat.id}`).expect(404);
      await me(token).expect(200);
      await session.delete(`${TOKENS}/${pat.id}`).expect(204);
      const res = await me(token).expect(401);
      expect(res.body.message).toBe('invalid_token');
      await session.delete(`${TOKENS}/${pat.id}`).expect(404);
    });
  });

  describe('Bearer authentication', () => {
    it('authenticates as the owner without Origin or CSRF; first use is audited once', async () => {
      const user = await createUser(t);
      const { token, pat } = await createPat(user);
      const res = await me(token).expect(200);
      expect(res.body).toMatchObject({ id: user.id, username: user.username });
      await me(token).expect(200);
      const row = await t.prisma.personalAccessToken.findUniqueOrThrow({ where: { id: pat.id } });
      expect(row.lastUsedAt).not.toBeNull();
      await expect(t.prisma.auditLog.count({ where: { action: 'pat.used', targetId: pat.id } })).resolves.toBe(1);
    });

    it('api:write includes api:read', async () => {
      const { token } = await createPat(await createUser(t), { name: 'w', scopes: ['api:write'], expiresInDays: 1 });
      await me(token).expect(200);
    });

    it('rejects malformed, unknown, expired tokens with 401', async () => {
      const { token } = await createPat(await createUser(t), { name: 'short', scopes: ['api:read'], expiresInDays: 1 });
      const typo = token.slice(0, 20) + (token[20] === 'a' ? 'b' : 'a') + token.slice(21);
      await me(typo).expect(401);
      await me('tyrp_nonsense').expect(401);
      await me(`ghp_${'a'.repeat(36)}`).expect(401);
      t.clock.advance(DAY + 1000);
      await me(token).expect(401);
    });

    it('A11/§5.4: PATs are refused on auth/* and admin/* routes, even an ADMIN’s', async () => {
      const admin = await createUser(t, { role: 'ADMIN' });
      const { token } = await createPat(admin, { name: 'all', scopes: ['api:write'], expiresInDays: 30 });
      const target = await createUser(t);
      const attempts = [
        request(t.http).get('/api/v1/auth/session'),
        request(t.http).get(TOKENS),
        request(t.http).post(TOKENS).send({ name: 'more', scopes: ['api:write'], expiresInDays: 365 }),
        request(t.http).get('/api/v1/admin/users'),
        request(t.http).post(`/api/v1/admin/users/${target.id}/password-reset`),
        request(t.http).post(`/api/v1/admin/users/${target.id}/suspend`),
        request(t.http).get('/api/v1/admin/audit-logs'),
        request(t.http).post('/api/v1/auth/password/change').send({ currentPassword: 'x', newPassword: 'y' }),
      ];
      for (const attempt of attempts) {
        const res = await attempt.set(bearer(token));
        expect(res.status).toBe(401);
        expect(res.body.message).toBe('pat_not_allowed');
      }
      await expect(t.prisma.personalAccessToken.count({ where: { userId: admin.id } })).resolves.toBe(1);
      await expect(t.prisma.passwordResetToken.count({ where: { userId: target.id } })).resolves.toBe(0);
    });

    it('a Bearer header does not bypass the Origin check on public routes', async () => {
      const user = await createUser(t);
      const { token } = await createPat(user);
      await request(t.http)
        .post('/api/v1/auth/login')
        .set(bearer(token))
        .send({ login: user.username, password: 'whatever, long enough' })
        .expect(403);
    });

    it('A7: suspension invalidates the PAT; reactivation does not bring it back', async () => {
      const user = await createUser(t);
      const { token } = await createPat(user);
      await me(token).expect(200);
      const admin = as(t, await activeSession(t, await createUser(t, { role: 'ADMIN' })));
      await admin.post(`/api/v1/admin/users/${user.id}/suspend`).expect(200);
      await me(token).expect(401);
      await admin.post(`/api/v1/admin/users/${user.id}/reactivate`).expect(200);
      await me(token).expect(401);
    });

    it('a PAT stops working as soon as the user is not ACTIVE, even before revocation', async () => {
      const user = await createUser(t);
      const { token } = await createPat(user);
      await t.prisma.user.update({ where: { id: user.id }, data: { status: 'DEACTIVATED' } });
      await me(token).expect(401);
    });
  });
});
