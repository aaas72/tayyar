import request from 'supertest';
import { SessionInfoSchema, TotpSetupResponseSchema } from '@tayyar/shared';
import { base32Decode } from '../src/core/crypto/base32.js';
import { hotp, totpStep } from '../src/core/crypto/totp.js';
import type { User } from '../src/generated/prisma/client.js';
import { ORIGIN, PASSWORD, cookie, createTestApp, createUser, login, randomIp, sessionToken, type TestApp } from './helpers/app.js';

const MFA = '/api/v1/auth/mfa';

/**
 * ADR-052: MFA_ENFORCE=false (development only) drops the ADMIN/AUDITOR MFA requirement; the default keeps it.
 * ADR-061: MFA_ENABLED=false switches two-step verification off as a whole.
 */
describe('MFA_ENFORCE and MFA_ENABLED (e2e)', () => {
  let on: TestApp;
  let off: TestApp;
  let disabled: TestApp;

  beforeAll(async () => {
    [on, off, disabled] = await Promise.all([
      createTestApp({ SCHEDULER_ENABLED: false }),
      createTestApp({ SCHEDULER_ENABLED: false, MFA_ENFORCE: false }),
      createTestApp({ SCHEDULER_ENABLED: false, MFA_ENABLED: false }),
    ]);
  });

  afterAll(async () => {
    await Promise.all([on.close(), off.close(), disabled.close()]);
  });

  const post = (t: TestApp, token: string, csrf: string, path: string, body: object) =>
    request(t.http).post(path).set('Origin', ORIGIN).set('Cookie', cookie(token)).set('X-Forwarded-For', randomIp()).set('X-CSRF-Token', csrf).send(body);
  const info = async (t: TestApp, token: string) => SessionInfoSchema.parse((await request(t.http).get('/api/v1/auth/session').set('Cookie', cookie(token)).expect(200)).body);
  async function signIn(t: TestApp, user: User) {
    const res = await login(t, user.username).expect(200);
    const token = sessionToken(res)!;
    return { status: res.body.status as string, token, csrf: (await info(t, token)).csrfToken };
  }

  it('default: ADMIN and AUDITOR must enrol; the session says MFA is required', async () => {
    for (const role of ['ADMIN', 'AUDITOR'] as const) {
      const s = await signIn(on, await createUser(on, { role }));
      expect(s.status).toBe('MFA_ENROLLMENT_REQUIRED');
      expect((await info(on, s.token)).user.mfaRequired).toBe(true);
    }
    const user = await signIn(on, await createUser(on));
    expect((await info(on, user.token)).user.mfaRequired).toBe(false);
  });

  it('off: ADMIN and AUDITOR sign in with the password alone and reach admin routes', async () => {
    for (const role of ['ADMIN', 'AUDITOR'] as const) {
      const s = await signIn(off, await createUser(off, { role }));
      expect(s.status).toBe('ACTIVE');
      const me = await info(off, s.token);
      expect(me).toMatchObject({ user: { systemRole: role, mfaEnabled: false, mfaRequired: false }, session: { state: 'ACTIVE' } });
      await request(off.http).get('/api/v1/admin/system').set('Cookie', cookie(s.token)).expect(200);
    }
  });

  it('off: an ADMIN who turned MFA on still verifies it at login, and may turn it off', async () => {
    const admin = await createUser(off, { role: 'ADMIN' });
    const start = await signIn(off, admin);
    const setup = TotpSetupResponseSchema.parse((await post(off, start.token, start.csrf, `${MFA}/totp/setup`, { password: PASSWORD }).expect(200)).body);
    const code = () => hotp(base32Decode(setup.secret), totpStep(off.clock.now().getTime()));
    const confirmed = await post(off, start.token, start.csrf, `${MFA}/totp/confirm`, { code: code() }).expect(200);
    const token = sessionToken(confirmed)!;
    expect((await login(off, admin.username).expect(200)).body.status).toBe('MFA_REQUIRED');
    off.clock.advance(30_000);
    await post(off, token, (await info(off, token)).csrfToken, `${MFA}/totp/disable`, { password: PASSWORD, code: code() }).expect(204);
    off.clock.offsetMs = 0;
    expect((await login(off, admin.username).expect(200)).body.status).toBe('ACTIVE');
  });

  it('MFA_ENABLED=false: an ADMIN with a confirmed factor signs in with the password alone; MFA routes are gone; the factor is kept', async () => {
    const admin = await createUser(on, { role: 'ADMIN' });
    const start = await signIn(on, admin);
    expect(start.status).toBe('MFA_ENROLLMENT_REQUIRED');
    const setup = TotpSetupResponseSchema.parse((await post(on, start.token, start.csrf, `${MFA}/totp/setup`, { password: PASSWORD }).expect(200)).body);
    await post(on, start.token, start.csrf, `${MFA}/totp/confirm`, { code: hotp(base32Decode(setup.secret), totpStep(on.clock.now().getTime())) }).expect(200);
    const pending = await signIn(on, admin);
    expect(pending.status).toBe('MFA_REQUIRED');

    const s = await signIn(disabled, admin);
    expect(s.status).toBe('ACTIVE');
    expect(await info(disabled, s.token)).toMatchObject({
      user: { systemRole: 'ADMIN', mfaEnabled: false, mfaRequired: false, mfaAvailable: false },
      session: { state: 'ACTIVE' },
    });
    await request(disabled.http).get('/api/v1/admin/system').set('Cookie', cookie(s.token)).expect(200);
    for (const path of ['totp/setup', 'totp/disable', 'recovery-codes']) {
      expect((await post(disabled, s.token, s.csrf, `${MFA}/${path}`, { password: PASSWORD, code: '000000' }).expect(404)).body.message).toBe('mfa_disabled');
    }

    // A session stopped at the code step before the switch: sign in again.
    await request(disabled.http).get('/api/v1/auth/session').set('Cookie', cookie(pending.token)).expect(401);

    // Changing the password asks for no code.
    await post(disabled, s.token, s.csrf, '/api/v1/auth/password/change', { currentPassword: PASSWORD, newPassword: 'kırmızı balon akşam uçar' }).expect(204);

    // Switched back on, the factor is still there.
    expect((await login(on, admin.username, 'kırmızı balon akşam uçar').expect(200)).body.status).toBe('MFA_REQUIRED');
    expect((await info(on, (await signIn(on, await createUser(on))).token)).user.mfaAvailable).toBe(true);
  });
});
