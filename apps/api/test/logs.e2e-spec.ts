import type { LoggerService } from '@nestjs/common';
import request from 'supertest';
import { CleanupJobs } from '../src/core/scheduler/cleanup.jobs.js';
import { base32Decode } from '../src/core/crypto/base32.js';
import { hotp, totpStep } from '../src/core/crypto/totp.js';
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
  sessionToken,
  tokenFromLink,
  type TestApp,
} from './helpers/app.js';

/** Collects everything the app logs, at every level. */
class CapturingLogger implements LoggerService {
  readonly lines: string[] = [];
  private push(level: string, args: unknown[]) {
    this.lines.push(`${level} ${args.map((a) => (a instanceof Error ? `${a.message}\n${a.stack}` : String(a))).join(' ')}`);
  }
  log(...a: unknown[]) { this.push('log', a); }
  error(...a: unknown[]) { this.push('error', a); }
  warn(...a: unknown[]) { this.push('warn', a); }
  debug(...a: unknown[]) { this.push('debug', a); }
  verbose(...a: unknown[]) { this.push('verbose', a); }
  fatal(...a: unknown[]) { this.push('fatal', a); }
}

/**
 * A15: no secret reaches the logs. Every flow that handles a secret runs
 * with full logging (Nest logger at all levels, plus anything written to
 * stdout/stderr or console), including failures and a forced 500; then the
 * captured output is searched for each secret value.
 */
describe('No secrets in logs (A15, e2e)', () => {
  const logger = new CapturingLogger();
  const raw: string[] = [];
  const secrets = new Map<string, string>();
  const restore: (() => void)[] = [];
  let t: TestApp;

  beforeAll(async () => {
    for (const stream of [process.stdout, process.stderr]) {
      const original = stream.write.bind(stream);
      stream.write = ((chunk: unknown, ...rest: unknown[]) => {
        raw.push(String(chunk));
        return (original as (...args: unknown[]) => boolean)(chunk, ...rest);
      }) as typeof stream.write;
      restore.push(() => (stream.write = original));
    }
    for (const method of ['log', 'info', 'warn', 'error', 'debug'] as const) {
      const original = console[method];
      console[method] = (...args: unknown[]) => {
        raw.push(args.map(String).join(' '));
        original(...args);
      };
      restore.push(() => (console[method] = original));
    }
    t = await createTestApp({}, logger);
  });

  afterAll(async () => {
    await t.close();
    for (const undo of restore) undo();
  });

  it('runs the secret-handling flows', async () => {
    const wrongPassword = 'definitely-wrong-password-123';
    secrets.set('password', PASSWORD);
    secrets.set('wrong password', wrongPassword);

    // login: success and failures, CSRF
    const user = await createUser(t);
    await login(t, user.username, wrongPassword).expect(401);
    await login(t, `ghost-${user.username}`, wrongPassword).expect(401);
    const res = await login(t, user.username).expect(200);
    const token = sessionToken(res)!;
    secrets.set('session token', token);
    const info = await request(t.http).get('/api/v1/auth/session').set('Cookie', cookie(token)).expect(200);
    secrets.set('csrf token', info.body.csrfToken);
    const s = { token, csrf: info.body.csrfToken as string };

    // MFA setup, confirm, recovery code use, wrong codes
    const setup = await as(t, s).post('/api/v1/auth/mfa/totp/setup', { password: PASSWORD }).expect(200);
    secrets.set('totp secret', setup.body.secret);
    const code = hotp(base32Decode(setup.body.secret), totpStep(t.clock.now().getTime()));
    const confirmed = await as(t, s).post('/api/v1/auth/mfa/totp/confirm', { code }).expect(200);
    confirmed.body.recoveryCodes.forEach((c: string, i: number) => secrets.set(`recovery code ${i}`, c));
    const pending = sessionToken(await login(t, user.username).expect(200))!;
    const pendingCsrf = (await request(t.http).get('/api/v1/auth/session').set('Cookie', cookie(pending))).body.csrfToken;
    await as(t, { token: pending, csrf: pendingCsrf }).post('/api/v1/auth/mfa/verify', { code: '000000' }).expect(401);
    const verified = await as(t, { token: pending, csrf: pendingCsrf })
      .post('/api/v1/auth/mfa/verify', { recoveryCode: confirmed.body.recoveryCodes[0] })
      .expect(200);
    const active = sessionToken(verified)!;
    secrets.set('active session token', active);
    const activeCsrf = (await request(t.http).get('/api/v1/auth/session').set('Cookie', cookie(active))).body.csrfToken;

    // PAT: create, use, misuse
    const pat = await as(t, { token: active, csrf: activeCsrf })
      .post('/api/v1/auth/tokens', { name: 'log-test', scopes: ['api:read'], expiresInDays: 1 })
      .expect(201);
    secrets.set('pat', pat.body.token);
    await request(t.http).get('/api/v1/user').set('Authorization', `Bearer ${pat.body.token}`).expect(200);
    await request(t.http).get('/api/v1/auth/session').set('Authorization', `Bearer ${pat.body.token}`).expect(401);

    // admin: create user (activation link), reset link, completion, reuse
    const admin = as(t, await activeSession(t, await createUser(t, { role: 'ADMIN' })));
    const created = await admin
      .post('/api/v1/admin/users', { username: `log-${Date.now()}`, email: `log-${Date.now()}@example.invalid`, displayName: 'Log' })
      .expect(201);
    const activation = tokenFromLink(created.body.link.url);
    secrets.set('activation token', activation);
    const newPassword = 'turuncu kedi çatıda uyur';
    secrets.set('new password', newPassword);
    await completeReset(t, activation, newPassword).expect(204);
    await completeReset(t, activation, newPassword).expect(400);
    const reset = await admin.post(`/api/v1/admin/users/${created.body.user.id}/password-reset`).expect(201);
    secrets.set('reset token', tokenFromLink(reset.body.url));
    await completeReset(t, tokenFromLink(reset.body.url), 'short').expect(400);

    // validation errors echo nothing back into logs; a forced 500 is logged
    await request(t.http)
      .post('/api/v1/auth/login')
      .set('Origin', ORIGIN)
      .send({ login: user.username, password: PASSWORD, extra: PASSWORD })
      .expect(400);
    // Only the log lines matter here. With the clock a century back no row is
    // old enough to delete, so this run cannot race scheduler.e2e-spec.ts,
    // which runs in parallel and counts what its own job deletes.
    const century = 100 * 365 * 86_400_000;
    t.clock.advance(-century);
    try {
      await t.app.get(CleanupJobs).runAll();
    } finally {
      t.clock.advance(century);
    }
    const prisma = t.prisma as unknown as { session: { findUnique: unknown } };
    const original = prisma.session.findUnique;
    prisma.session.findUnique = () => Promise.reject(new Error('simulated database failure'));
    try {
      await request(t.http).get('/api/v1/auth/session').set('Cookie', cookie(active)).expect(500);
    } finally {
      prisma.session.findUnique = original;
    }
  });

  it('captured output contains none of the secrets', () => {
    const output = [...logger.lines, ...raw].join('\n');
    // sanity: logging really was captured
    expect(output).toMatch(/simulated database failure/);
    expect(output).toMatch(/Scheduler|reset_tokens/);
    expect(secrets.size).toBeGreaterThanOrEqual(18);
    for (const [name, value] of secrets) {
      expect(output.includes(value), `${name} appears in the logs`).toBe(false);
    }
  });
});
