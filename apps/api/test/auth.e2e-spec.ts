import request from 'supertest';
import { SessionInfoSchema } from '@tayyar/shared';
import { SESSION_COOKIE } from '../src/modules/auth/session.service.js';
import {
  ORIGIN,
  PASSWORD,
  cookie,
  createTestApp,
  createUser,
  login,
  randomIp,
  sessionToken,
  signIn,
  type TestApp,
} from './helpers/app.js';

const HOUR = 3_600_000;

/**
 * Phase 2 login, session, CSRF and brute-force behaviour (P2-07, P2-08;
 * acceptance tests A1-A6). Real HTTP stack (configureApp) and PostgreSQL.
 */
describe('Authentication (e2e)', () => {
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

  const getSession = (token: string) => request(t.http).get('/api/v1/auth/session').set('Cookie', cookie(token));
  const logout = (token: string, csrf?: string) => {
    const req = request(t.http).post('/api/v1/auth/logout').set('Origin', ORIGIN).set('Cookie', cookie(token));
    return csrf === undefined ? req : req.set('X-CSRF-Token', csrf);
  };

  describe('login', () => {
    it('issues a hardened session cookie and never puts the token in the body', async () => {
      const user = await createUser(t);
      const res = await login(t, user.username).expect(200);
      expect(res.body).toEqual({ status: 'ACTIVE' });
      const setCookie = ([] as string[]).concat(res.headers['set-cookie'] ?? []).join('\n');
      expect(setCookie).toMatch(new RegExp(`^${SESSION_COOKIE}=[A-Za-z0-9_-]{43};`));
      expect(setCookie).toMatch(/; HttpOnly/);
      expect(setCookie).toMatch(/; Secure/);
      expect(setCookie).toMatch(/; SameSite=Lax/);
      expect(setCookie).toMatch(/; Path=\//);
      expect(setCookie).not.toMatch(/Domain=/i);
      expect(JSON.stringify(res.body)).not.toContain(sessionToken(res));
    });

    it('stores only the SHA-256 of the token', async () => {
      const user = await createUser(t);
      const { token } = await signIn(t, user);
      const row = await t.prisma.session.findFirstOrThrow({ where: { userId: user.id } });
      expect(Buffer.from(row.tokenHash).toString('base64url')).not.toBe(token);
      expect(row.tokenHash).toHaveLength(32);
    });

    it('accepts the e-mail address, case-insensitively', async () => {
      const user = await createUser(t);
      await login(t, user.email.toUpperCase()).expect(200);
    });

    it('A1: every failure gives the same 401 and is audited without the password', async () => {
      const active = await createUser(t);
      const notActivated = await createUser(t, { password: null });
      const suspended = await createUser(t, { status: 'SUSPENDED' });
      const responses = await Promise.all([
        login(t, active.username, 'wrong password, long enough'),
        login(t, `nobody-${active.username}`),
        login(t, notActivated.username),
        login(t, suspended.username), // correct password
      ]);
      for (const res of responses) {
        expect(res.status).toBe(401);
        expect(res.body).toEqual(responses[0]!.body);
        expect(sessionToken(res)).toBeUndefined();
      }
      const rows = await t.prisma.auditLog.findMany({
        where: {
          action: 'auth.login.failed',
          actorUsername: { in: [active.username, `nobody-${active.username}`, notActivated.username, suspended.username] },
        },
      });
      expect(rows.map((r) => (r.metadata as { reason: string }).reason).sort()).toEqual([
        'bad_password',
        'not_activated',
        'status_suspended',
        'unknown_user',
      ]);
      const dump = JSON.stringify(rows, (_k, v: unknown) => (typeof v === 'bigint' ? v.toString() : v));
      expect(dump).not.toContain('wrong password');
      expect(dump).not.toContain(PASSWORD);
    });

    it('rejects unknown fields and oversized passwords (zod)', async () => {
      const user = await createUser(t);
      await request(t.http)
        .post('/api/v1/auth/login')
        .set('Origin', ORIGIN)
        .send({ login: user.username, password: PASSWORD, role: 'ADMIN' })
        .expect(400);
      await login(t, user.username, 'x'.repeat(129)).expect(400);
    });

    it('records the client IP from X-Forwarded-For sent by a trusted proxy', async () => {
      const user = await createUser(t);
      await login(t, user.username, PASSWORD, '203.0.113.7').expect(200);
      const session = await t.prisma.session.findFirstOrThrow({ where: { userId: user.id } });
      expect(session.ip).toBe('203.0.113.7');
    });
  });

  describe('Origin check (CSRF on public routes)', () => {
    it('rejects login without Origin and Referer', async () => {
      const user = await createUser(t);
      const res = await request(t.http).post('/api/v1/auth/login').send({ login: user.username, password: PASSWORD });
      expect(res.status).toBe(403);
      expect(res.body.message).toBe('origin_not_allowed');
    });

    it('rejects a foreign Origin, even with a valid Referer', async () => {
      const user = await createUser(t);
      await request(t.http)
        .post('/api/v1/auth/login')
        .set('Origin', 'https://evil.example')
        .set('Referer', `${ORIGIN}/login`)
        .send({ login: user.username, password: PASSWORD })
        .expect(403);
    });

    it('falls back to the Referer origin', async () => {
      const user = await createUser(t);
      await request(t.http)
        .post('/api/v1/auth/login')
        .set('Referer', `${ORIGIN}/login?next=/`)
        .set('X-Forwarded-For', randomIp())
        .send({ login: user.username, password: PASSWORD })
        .expect(200);
    });
  });

  describe('session', () => {
    it('GET /auth/session requires a session', async () => {
      await request(t.http).get('/api/v1/auth/session').expect(401);
      await getSession('not-a-real-token').expect(401);
    });

    it('returns the user, session state and a CSRF token, not cacheable', async () => {
      const user = await createUser(t);
      const { token } = await signIn(t, user);
      const res = await getSession(token).expect(200);
      const info = SessionInfoSchema.parse(res.body);
      expect(info.user).toMatchObject({ id: user.id, username: user.username, systemRole: 'USER', mfaEnabled: false });
      expect(info.session.state).toBe('ACTIVE');
      expect(res.headers['cache-control']).toBe('no-store');
      expect(JSON.stringify(res.body)).not.toContain(token);
      expect(JSON.stringify(res.body)).not.toContain('passwordHash');
    });

    it('session fixation: a cookie brought to login is revoked and replaced', async () => {
      const user = await createUser(t);
      const { token: planted } = await signIn(t, user); // e.g. a token an attacker knows
      const res = await login(t, user.username).set('Cookie', cookie(planted)).expect(200);
      const fresh = sessionToken(res)!;
      expect(fresh).not.toBe(planted);
      await getSession(planted).expect(401);
      await getSession(fresh).expect(200);
      const old = await t.prisma.session.findFirstOrThrow({ where: { userId: user.id, revokedReason: 'rotated' } });
      expect(old.revokedAt).not.toBeNull();
    });

    it('expires after the idle timeout (8h)', async () => {
      const user = await createUser(t);
      const { token } = await signIn(t, user);
      t.clock.advance(8 * HOUR + 1000);
      await getSession(token).expect(401);
    });

    it('activity extends the idle window but never the absolute limit (7d)', async () => {
      const user = await createUser(t);
      const { token } = await signIn(t, user);
      for (let elapsed = 0; elapsed < 7 * 24; elapsed += 7) {
        t.clock.advance(7 * HOUR);
        const res = await getSession(token);
        expect(res.status).toBe(elapsed + 7 < 7 * 24 ? 200 : 401);
      }
      t.clock.advance(7 * HOUR);
      await getSession(token).expect(401);
    });

    it('an MFA enrollment session (AUDITOR without MFA) expires after 15 minutes', async () => {
      const admin = await createUser(t, { role: 'AUDITOR' });
      const res = await login(t, admin.username).expect(200);
      expect(res.body.status).toBe('MFA_ENROLLMENT_REQUIRED');
      const token = sessionToken(res)!;
      t.clock.advance(14 * 60_000);
      await getSession(token).expect(200);
      t.clock.advance(2 * 60_000);
      await getSession(token).expect(401);
    });

    it('A11 (part): an ADMIN without MFA only gets an enrollment session', async () => {
      const admin = await createUser(t, { role: 'ADMIN' });
      const res = await login(t, admin.username).expect(200);
      expect(res.body.status).toBe('MFA_ENROLLMENT_REQUIRED');
      const token = sessionToken(res)!;
      await getSession(token).expect(200);
      const denied = await request(t.http).get('/api/v1/auth/sessions').set('Cookie', cookie(token)).expect(403);
      expect(denied.body.message).toBe('mfa_enrollment_required');
    });

    it('A7 (part): suspending the user invalidates the session on the next request', async () => {
      const user = await createUser(t);
      const { token } = await signIn(t, user);
      await t.prisma.user.update({ where: { id: user.id }, data: { status: 'SUSPENDED' } });
      await getSession(token).expect(401);
      await login(t, user.username).expect(401);
    });

    it('lists own sessions and revokes one; other users’ sessions look unknown', async () => {
      const user = await createUser(t);
      const other = await createUser(t);
      const a = await signIn(t, user);
      const b = await signIn(t, user);
      const o = await signIn(t, other);
      const list = await request(t.http).get('/api/v1/auth/sessions').set('Cookie', cookie(a.token)).expect(200);
      expect(list.body).toHaveLength(2);
      expect(list.body.filter((s: { current: boolean }) => s.current)).toHaveLength(1);
      const otherSession = await t.prisma.session.findFirstOrThrow({ where: { userId: other.id } });
      await request(t.http)
        .delete(`/api/v1/auth/sessions/${otherSession.id}`)
        .set('Origin', ORIGIN)
        .set('Cookie', cookie(a.token))
        .set('X-CSRF-Token', a.csrf)
        .expect(404);
      await getSession(o.token).expect(200);
      const bId = list.body.find((s: { current: boolean }) => !s.current).id;
      await request(t.http)
        .delete(`/api/v1/auth/sessions/${bId}`)
        .set('Origin', ORIGIN)
        .set('Cookie', cookie(a.token))
        .set('X-CSRF-Token', a.csrf)
        .expect(204);
      await getSession(b.token).expect(401);
      await getSession(a.token).expect(200);
    });
  });

  describe('CSRF token', () => {
    it('logout without, with a wrong, or with another session’s token is 403', async () => {
      const user = await createUser(t);
      const mine = await signIn(t, user);
      const theirs = await signIn(t, await createUser(t));
      expect((await logout(mine.token).expect(403)).body.message).toBe('csrf_token_invalid');
      await logout(mine.token, 'forged').expect(403);
      await logout(mine.token, theirs.csrf).expect(403);
      await getSession(mine.token).expect(200);
    });

    it('logout with the right token ends the session and clears the cookie', async () => {
      const user = await createUser(t);
      const { token, csrf } = await signIn(t, user);
      const res = await logout(token, csrf).expect(204);
      expect(([] as string[]).concat(res.headers['set-cookie'] ?? []).join()).toMatch(
        new RegExp(`${SESSION_COOKIE}=;.*Expires=Thu, 01 Jan 1970`),
      );
      await getSession(token).expect(401);
      await logout(token, csrf).expect(401);
      const audit = await t.prisma.auditLog.findFirst({ where: { action: 'auth.logout', actorId: user.id } });
      expect(audit).not.toBeNull();
    });

    it('the CSRF token changes when the session is rotated', async () => {
      const user = await createUser(t);
      const first = await signIn(t, user);
      const second = await signIn(t, user);
      expect(second.csrf).not.toBe(first.csrf);
    });
  });

  describe('brute-force protection', () => {
    it('A2: 5 wrong passwords lock the account progressively; no password check while locked', async () => {
      const user = await createUser(t);
      const wrong = 'wrong password, long enough';
      for (let i = 1; i <= 4; i++) await login(t, user.username, wrong).expect(401);
      const locked = await login(t, user.username, wrong).expect(429);
      expect(Number(locked.headers['retry-after'])).toBeGreaterThanOrEqual(59);
      expect(Number(locked.headers['retry-after'])).toBeLessThanOrEqual(60);
      // the right password does not help while locked
      await login(t, user.username).expect(429);
      // 1 minute later: the next failure locks for 2 minutes
      t.clock.advance(61_000);
      const again = await login(t, user.username, wrong).expect(429);
      expect(Number(again.headers['retry-after'])).toBeGreaterThan(110);
      t.clock.advance(121_000);
      await login(t, user.username).expect(200);
      const row = await t.prisma.user.findUniqueOrThrow({ where: { id: user.id } });
      expect(row).toMatchObject({ failedLoginCount: 0, lockedUntil: null });
    });

    it('unknown usernames lock the same way (no account enumeration)', async () => {
      const name = `ghost-${Date.now()}`;
      for (let i = 1; i <= 4; i++) await login(t, name).expect(401);
      const res = await login(t, name).expect(429);
      expect(Number(res.headers['retry-after'])).toBeGreaterThanOrEqual(59);
    });

    it('limits login to 20 requests per minute per IP', async () => {
      const ip = randomIp();
      for (let i = 0; i < 20; i++) await login(t, `ip-limit-${i}-${Date.now()}`, PASSWORD, ip).expect(401);
      const res = await login(t, `ip-limit-x-${Date.now()}`, PASSWORD, ip).expect(429);
      expect(res.headers['retry-after']).toBeDefined();
      // another client is not affected
      await login(t, `ip-limit-y-${Date.now()}`).expect(401);
    });
  });
});

describe('Authentication with untrusted proxies (e2e)', () => {
  it('ignores X-Forwarded-For from a peer that is not in TRUSTED_PROXIES', async () => {
    const t = await createTestApp({ TRUSTED_PROXIES: ['192.0.2.0/24'] });
    try {
      const user = await createUser(t);
      await login(t, user.username, PASSWORD, '203.0.113.9').expect(200);
      const session = await t.prisma.session.findFirstOrThrow({ where: { userId: user.id } });
      expect(session.ip).not.toBe('203.0.113.9');
      expect(session.ip).toMatch(/127\.0\.0\.1|::1/);
    } finally {
      await t.close();
    }
  });
});
