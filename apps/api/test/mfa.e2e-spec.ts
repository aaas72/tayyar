import { randomBytes } from 'node:crypto';
import request from 'supertest';
import { RecoveryCodesResponseSchema, TotpSetupResponseSchema } from '@tayyar/shared';
import { base32Decode } from '../src/core/crypto/base32.js';
import { hotp, totpStep } from '../src/core/crypto/totp.js';
import type { User } from '../src/generated/prisma/client.js';
import {
  ORIGIN,
  PASSWORD,
  activeSession,
  as,
  cookie,
  createTestApp,
  createUser,
  login,
  randomIp,
  sessionToken,
  type TestApp,
} from './helpers/app.js';

const MFA = '/api/v1/auth/mfa';
const STEP = 30_000;

/**
 * MFA / TOTP, recovery codes, admin MFA reset and password change
 * (P2-10 change part, P2-11; acceptance tests A4, A8, A9, A11, A13).
 */
describe('MFA (e2e)', () => {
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

  /** Code for the current test-clock time. */
  const codeNow = (secret: string) => hotp(base32Decode(secret), totpStep(t.clock.now().getTime()));
  /** Moves to the next 30 s step (a step can be used once) and returns its code. */
  const nextCode = (secret: string) => {
    t.clock.advance(STEP);
    return codeNow(secret);
  };

  const post = (token: string, path: string, body: object, csrf?: string) =>
    request(t.http)
      .post(path)
      .set('Origin', ORIGIN)
      .set('Cookie', cookie(token))
      .set('X-Forwarded-For', randomIp())
      .set('X-CSRF-Token', csrf ?? '')
      .send(body);

  async function csrfOf(token: string): Promise<string> {
    const res = await request(t.http).get('/api/v1/auth/session').set('Cookie', cookie(token)).expect(200);
    return res.body.csrfToken;
  }

  /** Password login; returns the (possibly pending) session token. */
  async function passwordStep(user: User, password = PASSWORD) {
    const res = await login(t, user.username, password).expect(200);
    const token = sessionToken(res)!;
    return { token, csrf: await csrfOf(token), status: res.body.status as string };
  }

  /** Full enrollment through the API; returns the secret, codes and the new ACTIVE token. */
  async function enroll(user: User) {
    const start = await passwordStep(user);
    const setup = TotpSetupResponseSchema.parse(
      (await post(start.token, `${MFA}/totp/setup`, { password: PASSWORD }, start.csrf).expect(200)).body,
    );
    const res = await post(start.token, `${MFA}/totp/confirm`, { code: codeNow(setup.secret) }, start.csrf).expect(200);
    const token = sessionToken(res)!;
    return {
      secret: setup.secret,
      recoveryCodes: RecoveryCodesResponseSchema.parse(res.body).recoveryCodes,
      token,
      csrf: await csrfOf(token),
      startToken: start.token,
    };
  }

  /** Password + TOTP login; returns the ACTIVE token. */
  async function fullLogin(user: User, secret: string) {
    const pending = await passwordStep(user);
    expect(pending.status).toBe('MFA_REQUIRED');
    const res = await post(pending.token, `${MFA}/verify`, { code: nextCode(secret) }, pending.csrf).expect(200);
    const token = sessionToken(res)!;
    return { token, csrf: await csrfOf(token) };
  }

  describe('enrollment', () => {
    it('ADMIN: enrollment session -> setup (password) -> confirm -> rotated ACTIVE session + 10 codes', async () => {
      const admin = await createUser(t, { role: 'ADMIN' });
      const start = await passwordStep(admin);
      expect(start.status).toBe('MFA_ENROLLMENT_REQUIRED');

      await post(start.token, `${MFA}/totp/setup`, { password: 'wrong password, long enough' }, start.csrf).expect(401);
      const setupRes = await post(start.token, `${MFA}/totp/setup`, { password: PASSWORD }, start.csrf).expect(200);
      const setup = TotpSetupResponseSchema.parse(setupRes.body);
      expect(setupRes.headers['cache-control']).toBe('no-store');
      expect(base32Decode(setup.secret)).toHaveLength(20);
      expect(setup.otpauthUri).toContain(`Tayyar%3A${admin.username}`);

      await post(start.token, `${MFA}/totp/confirm`, { code: '000000' }, start.csrf).expect(401);
      const res = await post(start.token, `${MFA}/totp/confirm`, { code: codeNow(setup.secret) }, start.csrf).expect(200);
      const codes = RecoveryCodesResponseSchema.parse(res.body).recoveryCodes;
      expect(new Set(codes).size).toBe(10);
      for (const c of codes) expect(c).toMatch(/^[A-Z2-7]{4}-[A-Z2-7]{4}-[A-Z2-7]{4}-[A-Z2-7]{4}$/);

      // A4: rotation, the enrollment token is dead, the new one is ACTIVE
      const next = sessionToken(res)!;
      expect(next).not.toBe(start.token);
      await request(t.http).get('/api/v1/auth/session').set('Cookie', cookie(start.token)).expect(401);
      const info = await request(t.http).get('/api/v1/auth/session').set('Cookie', cookie(next)).expect(200);
      expect(info.body.session.state).toBe('ACTIVE');
      expect(info.body.user.mfaEnabled).toBe(true);
      await request(t.http).get('/api/v1/admin/users').set('Cookie', cookie(next)).expect(200);
    });

    it('stores the secret encrypted and recovery codes hashed', async () => {
      const user = await createUser(t);
      const { secret, recoveryCodes } = await enroll(user);
      const factor = await t.prisma.mfaFactor.findUniqueOrThrow({ where: { userId: user.id } });
      const raw = base32Decode(secret);
      expect(Buffer.from(factor.secretEncrypted).includes(raw)).toBe(false);
      expect(factor.secretEncrypted.length).toBe(12 + 20 + 16);
      expect(factor.confirmedAt).not.toBeNull();
      const stored = await t.prisma.recoveryCode.findMany({ where: { userId: user.id } });
      expect(stored).toHaveLength(10);
      const dump = stored.map((r) => Buffer.from(r.codeHash).toString('hex')).join();
      for (const c of recoveryCodes) expect(dump).not.toContain(Buffer.from(c.replace(/-/g, '')).toString('hex'));
    });

    it('a second setup while MFA is enabled is refused (409)', async () => {
      const user = await createUser(t);
      const { token, csrf } = await enroll(user);
      await post(token, `${MFA}/totp/setup`, { password: PASSWORD }, csrf).expect(409);
    });

    it('elevated roles get a 1 hour idle limit after MFA', async () => {
      const admin = await createUser(t, { role: 'ADMIN' });
      const { token } = await enroll(admin);
      t.clock.advance(59 * 60_000);
      await request(t.http).get('/api/v1/auth/session').set('Cookie', cookie(token)).expect(200);
      t.clock.advance(61 * 60_000);
      await request(t.http).get('/api/v1/auth/session').set('Cookie', cookie(token)).expect(401);
    });
  });

  describe('login verification (A8)', () => {
    it('pending session: only verify, session info and logout', async () => {
      const user = await createUser(t);
      await enroll(user);
      const pending = await passwordStep(user);
      expect(pending.status).toBe('MFA_REQUIRED');
      const info = await request(t.http).get('/api/v1/auth/session').set('Cookie', cookie(pending.token)).expect(200);
      expect(info.body.session.state).toBe('MFA_PENDING');
      const denied = await request(t.http).get('/api/v1/auth/sessions').set('Cookie', cookie(pending.token)).expect(403);
      expect(denied.body.message).toBe('mfa_required');
      await post(pending.token, `${MFA}/totp/setup`, { password: PASSWORD }, pending.csrf).expect(403);
    });

    it('right code -> new ACTIVE session; the pending token dies; the same code cannot be replayed', async () => {
      const user = await createUser(t);
      const { secret } = await enroll(user);
      const pending = await passwordStep(user);
      const code = nextCode(secret);
      await post(pending.token, `${MFA}/verify`, { code: '123456' === code ? '654321' : '123456' }, pending.csrf).expect(401);
      const ok = await post(pending.token, `${MFA}/verify`, { code }, pending.csrf).expect(200);
      expect(ok.body).toEqual({ status: 'ACTIVE' });
      const active = sessionToken(ok)!;
      await request(t.http).get('/api/v1/auth/session').set('Cookie', cookie(pending.token)).expect(401);
      await request(t.http).get('/api/v1/auth/sessions').set('Cookie', cookie(active)).expect(200);

      const second = await passwordStep(user);
      const replay = await post(second.token, `${MFA}/verify`, { code }, second.csrf).expect(401);
      expect(replay.body.message).toBe('invalid_code');
      // an older step is rejected too
      t.clock.advance(-STEP);
      await post(second.token, `${MFA}/verify`, { code: codeNow(secret) }, second.csrf).expect(401);
    });

    it('accepts ±1 step of clock drift but not 2', async () => {
      const user = await createUser(t);
      const { secret } = await enroll(user);
      t.clock.advance(10 * STEP);
      const pending = await passwordStep(user);
      const twoBehind = hotp(base32Decode(secret), totpStep(t.clock.now().getTime()) - 2n);
      await post(pending.token, `${MFA}/verify`, { code: twoBehind }, pending.csrf).expect(401);
      const oneAhead = hotp(base32Decode(secret), totpStep(t.clock.now().getTime()) + 1n);
      await post(pending.token, `${MFA}/verify`, { code: oneAhead }, pending.csrf).expect(200);
    });

    it('the 5th wrong code ends the pending session', async () => {
      const user = await createUser(t);
      const { secret } = await enroll(user);
      const pending = await passwordStep(user);
      for (let i = 1; i <= 4; i++) {
        const res = await post(pending.token, `${MFA}/verify`, { code: '000000' }, pending.csrf).expect(401);
        expect(res.body.message).toBe('invalid_code');
      }
      const fifth = await post(pending.token, `${MFA}/verify`, { code: '000000' }, pending.csrf).expect(401);
      expect(fifth.body.message).toBe('mfa_attempts_exceeded');
      await post(pending.token, `${MFA}/verify`, { code: nextCode(secret) }, pending.csrf).expect(401);
      const row = await t.prisma.session.findFirstOrThrow({ where: { userId: user.id, revokedReason: 'mfa_failed' } });
      expect(row.mfaFailedAttempts).toBe(5);
      const failures = await t.prisma.auditLog.count({ where: { action: 'auth.mfa.failed', actorId: user.id } });
      expect(failures).toBe(5);
    });

    it('the pending session expires after 5 minutes', async () => {
      const user = await createUser(t);
      const { secret } = await enroll(user);
      const pending = await passwordStep(user);
      t.clock.advance(5 * 60_000 + 1000);
      await post(pending.token, `${MFA}/verify`, { code: codeNow(secret) }, pending.csrf).expect(401);
    });

    it('verify needs the CSRF token and an allowed Origin', async () => {
      const user = await createUser(t);
      const { secret } = await enroll(user);
      const pending = await passwordStep(user);
      await post(pending.token, `${MFA}/verify`, { code: nextCode(secret) }).expect(403);
      await request(t.http)
        .post(`${MFA}/verify`)
        .set('Origin', 'https://evil.example')
        .set('Cookie', cookie(pending.token))
        .set('X-CSRF-Token', pending.csrf)
        .send({ code: codeNow(secret) })
        .expect(403);
    });
  });

  describe('recovery codes (A9)', () => {
    it('a code works once; reuse is rejected; formatting is tolerated', async () => {
      const user = await createUser(t);
      const { recoveryCodes } = await enroll(user);
      const code = recoveryCodes[0]!;
      const first = await passwordStep(user);
      await post(first.token, `${MFA}/verify`, { recoveryCode: code.toLowerCase().replace(/-/g, ' ') }, first.csrf).expect(200);
      const second = await passwordStep(user);
      const reuse = await post(second.token, `${MFA}/verify`, { recoveryCode: code }, second.csrf).expect(401);
      expect(reuse.body.message).toBe('invalid_code');
      const audit = await t.prisma.auditLog.findFirstOrThrow({
        where: { action: 'auth.mfa.recovery_code_used', actorId: user.id },
      });
      expect(audit.metadata).toEqual({ remaining: 9 });
    });

    it('two parallel uses of one code: exactly one succeeds', async () => {
      const user = await createUser(t);
      const { recoveryCodes } = await enroll(user);
      const [a, b] = await Promise.all([passwordStep(user), passwordStep(user)]);
      const results = await Promise.all([
        post(a.token, `${MFA}/verify`, { recoveryCode: recoveryCodes[1] }, a.csrf),
        post(b.token, `${MFA}/verify`, { recoveryCode: recoveryCodes[1] }, b.csrf),
      ]);
      expect(results.map((r) => r.status).sort((x, y) => x - y)).toEqual([200, 401]);
    });

    it('regenerating (password + code) invalidates every earlier code', async () => {
      const user = await createUser(t);
      const enrolled = await enroll(user);
      await post(enrolled.token, `${MFA}/recovery-codes`, { password: PASSWORD, code: '000000' }, enrolled.csrf).expect(401);
      const res = await post(
        enrolled.token,
        `${MFA}/recovery-codes`,
        { password: PASSWORD, code: nextCode(enrolled.secret) },
        enrolled.csrf,
      ).expect(200);
      const fresh = RecoveryCodesResponseSchema.parse(res.body).recoveryCodes;
      const old = await passwordStep(user);
      await post(old.token, `${MFA}/verify`, { recoveryCode: enrolled.recoveryCodes[2] }, old.csrf).expect(401);
      const now = await passwordStep(user);
      await post(now.token, `${MFA}/verify`, { recoveryCode: fresh[0] }, now.csrf).expect(200);
    });
  });

  describe('disable', () => {
    it('a USER can disable MFA with password and code; other sessions end', async () => {
      const user = await createUser(t);
      const enrolled = await enroll(user);
      const other = await fullLogin(user, enrolled.secret);
      await post(enrolled.token, `${MFA}/totp/disable`, { password: PASSWORD, code: '000000' }, enrolled.csrf).expect(401);
      await post(
        enrolled.token,
        `${MFA}/totp/disable`,
        { password: PASSWORD, code: nextCode(enrolled.secret) },
        enrolled.csrf,
      ).expect(204);
      await request(t.http).get('/api/v1/auth/session').set('Cookie', cookie(other.token)).expect(401);
      await request(t.http).get('/api/v1/auth/session').set('Cookie', cookie(enrolled.token)).expect(200);
      expect((await login(t, user.username).expect(200)).body.status).toBe('ACTIVE');
      await expect(t.prisma.recoveryCode.count({ where: { userId: user.id } })).resolves.toBe(0);
    });

    it('ADMIN and AUDITOR cannot disable MFA', async () => {
      for (const role of ['ADMIN', 'AUDITOR'] as const) {
        const user = await createUser(t, { role });
        const enrolled = await enroll(user);
        const res = await post(
          enrolled.token,
          `${MFA}/totp/disable`,
          { password: PASSWORD, code: nextCode(enrolled.secret) },
          enrolled.csrf,
        ).expect(403);
        expect(res.body.message).toBe('mfa_required_for_role');
      }
    });
  });

  describe('admin MFA reset', () => {
    let admin: ReturnType<typeof as>;
    let adminUser: User;

    beforeAll(async () => {
      adminUser = await createUser(t, { role: 'ADMIN' });
      admin = as(t, await activeSession(t, adminUser));
    });

    it('needs a reason, is refused for oneself and for non-admins', async () => {
      const target = await createUser(t);
      await enroll(target);
      await admin.post(`/api/v1/admin/users/${target.id}/mfa-reset`, {}).expect(400);
      await admin.post(`/api/v1/admin/users/${adminUser.id}/mfa-reset`, { reason: 'lost phone' }).expect(403);
      const user = as(t, await activeSession(t, await createUser(t)));
      await user.post(`/api/v1/admin/users/${target.id}/mfa-reset`, { reason: 'lost phone' }).expect(403);
      await expect(t.prisma.mfaFactor.count({ where: { userId: target.id } })).resolves.toBe(1);
    });

    it('removes the factor, ends sessions and PATs, is audited; an ADMIN target must enroll again', async () => {
      const target = await createUser(t, { role: 'ADMIN' });
      const enrolled = await enroll(target);
      await t.prisma.personalAccessToken.create({
        data: {
          userId: target.id,
          name: 'x',
          tokenPrefix: 'tyrp_test',
          tokenHash: new Uint8Array(randomBytes(32)),
          scopes: ['api:read'],
          expiresAt: new Date(Date.now() + 86_400_000),
        },
      });
      const res = await admin.post(`/api/v1/admin/users/${target.id}/mfa-reset`, { reason: 'lost phone, ticket 42' }).expect(200);
      expect(res.body.mfaEnabled).toBe(false);
      await request(t.http).get('/api/v1/auth/session').set('Cookie', cookie(enrolled.token)).expect(401);
      const pat = await t.prisma.personalAccessToken.findFirstOrThrow({ where: { userId: target.id } });
      expect(pat.revokedAt).not.toBeNull();
      const audit = await t.prisma.auditLog.findFirstOrThrow({ where: { action: 'auth.mfa.reset', targetId: target.id } });
      expect(audit).toMatchObject({ actorId: adminUser.id, adminOverride: true });
      expect(audit.metadata).toMatchObject({ reason: 'lost phone, ticket 42', revokedSessions: 1, revokedPats: 1 });
      expect((await login(t, target.username).expect(200)).body.status).toBe('MFA_ENROLLMENT_REQUIRED');
      await admin.post(`/api/v1/admin/users/${target.id}/mfa-reset`, { reason: 'again' }).expect(409);
    });
  });

  describe('password change (A13, A4)', () => {
    const NEW = 'kırmızı balon akşam uçar';

    it('rejects a wrong current password (401) and policy violations (400)', async () => {
      const user = await createUser(t);
      const s = as(t, await activeSession(t, user));
      const wrong = await s.post('/api/v1/auth/password/change', { currentPassword: 'not my password!', newPassword: NEW }).expect(401);
      expect(wrong.body.message).toBe('invalid_password');
      const weak = await s.post('/api/v1/auth/password/change', { currentPassword: PASSWORD, newPassword: 'password1234' }).expect(400);
      expect(weak.body).toMatchObject({ message: 'password_policy', problems: ['common'] });
      await login(t, user.username, PASSWORD).expect(200);
    });

    it('MFA users must add a valid code', async () => {
      const user = await createUser(t);
      const enrolled = await enroll(user);
      const missing = await post(enrolled.token, '/api/v1/auth/password/change', { currentPassword: PASSWORD, newPassword: NEW }, enrolled.csrf).expect(401);
      expect(missing.body.message).toBe('mfa_code_required');
      await post(
        enrolled.token,
        '/api/v1/auth/password/change',
        { currentPassword: PASSWORD, newPassword: NEW, code: '000000' },
        enrolled.csrf,
      ).expect(401);
      await post(
        enrolled.token,
        '/api/v1/auth/password/change',
        { currentPassword: PASSWORD, newPassword: NEW, code: nextCode(enrolled.secret) },
        enrolled.csrf,
      ).expect(204);
    });

    it('ends every other session and rotates the current one', async () => {
      const user = await createUser(t);
      const mine = await activeSession(t, user);
      const other = await activeSession(t, user);
      const res = await as(t, mine).post('/api/v1/auth/password/change', { currentPassword: PASSWORD, newPassword: NEW }).expect(204);
      const rotated = sessionToken(res)!;
      expect(rotated).not.toBe(mine.token);
      await request(t.http).get('/api/v1/auth/session').set('Cookie', cookie(mine.token)).expect(401);
      await request(t.http).get('/api/v1/auth/session').set('Cookie', cookie(other.token)).expect(401);
      await request(t.http).get('/api/v1/auth/session').set('Cookie', cookie(rotated)).expect(200);
      await login(t, user.username, PASSWORD).expect(401);
      await login(t, user.username, NEW).expect(200);
      const audit = await t.prisma.auditLog.findFirstOrThrow({ where: { action: 'auth.password.changed', actorId: user.id } });
      expect(audit.metadata).toEqual({ revokedSessions: 1 });
    });
  });
});
