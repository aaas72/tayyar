import { randomBytes } from 'node:crypto';
import request from 'supertest';
import type { User } from '../src/generated/prisma/client.js';
import { FORGOT_MIN_RESPONSE_MS } from '../src/modules/auth/forgot-password.service.js';
import { EmailSenderJobs } from '../src/modules/email/email-sender.jobs.js';
import { activeSession, as, completeReset, createTestApp, createUser, login, ORIGIN, PASSWORD, randomIp, type TestApp } from './helpers/app.js';
import { lockOutbox, OUTBOX_LOCK_WAIT_MS } from './helpers/outbox-lock.js';
import { mailText, TestSmtpServer } from './helpers/smtp-server.js';

const NEW_PASSWORD = 'yeşil tren akşam beşte kalkar';

/** ADR-048 §5: self-service reset by e-mail without revealing whether an account exists. */
describe('Forgot password (e2e)', () => {
  let smtp: TestSmtpServer;
  let t: TestApp;
  let off: TestApp;
  let sender: EmailSenderJobs;

  // Shares the e-mail outbox with other files: one at a time.
  let unlock = (): void => undefined;

  beforeAll(async () => {
    unlock = await lockOutbox();
    smtp = await new TestSmtpServer().start();
    t = await createTestApp({ SMTP_HOST: '127.0.0.1', SMTP_PORT: smtp.port, SMTP_SECURITY: 'none', MAIL_FROM: 'git@example.invalid', SCHEDULER_ENABLED: false });
    off = await createTestApp({ SMTP_HOST: undefined, MAIL_FROM: undefined, SCHEDULER_ENABLED: false });
    sender = t.app.get(EmailSenderJobs);
  }, OUTBOX_LOCK_WAIT_MS);

  afterAll(async () => {
    await t.close();
    await off.close();
    await smtp.stop();
    unlock();
  });

  const forgot = (app: TestApp, loginName: string, ip = randomIp()) =>
    request(app.http).post('/api/v1/auth/password/forgot').set('Origin', ORIGIN).set('X-Forwarded-For', ip).send({ login: loginName });
  const outcomes = async (user: Pick<User, 'id'>) =>
    (await t.prisma.auditLog.findMany({ where: { action: 'auth.password.reset_requested', targetId: user.id }, orderBy: { seq: 'asc' } })).map(
      (r) => (r.metadata as { outcome: string }).outcome,
    );
  const resetRows = (user: Pick<User, 'id'>) => t.prisma.emailOutbox.findMany({ where: { recipientId: user.id, template: 'password_reset' } });
  /** Sends the outbox and returns the token from the user's newest e-mail. */
  const tokenFromMail = async (user: Pick<User, 'email'>) => {
    await sender.sendNow();
    const mails = smtp.received.filter((m) => m.to.includes(user.email));
    const match = /setup-password#token=([A-Za-z0-9_-]+)/.exec(mailText(mails.at(-1)!.data));
    return match![1]!;
  };

  it('features: on when SMTP is configured, off otherwise; the endpoint does not exist while off', async () => {
    expect((await request(t.http).get('/api/v1/auth/features').expect(200)).body).toEqual({ passwordResetByEmail: true });
    expect((await request(off.http).get('/api/v1/auth/features').expect(200)).body).toEqual({ passwordResetByEmail: false });
    await forgot(off, 'kimse').expect(404);
  });

  it('an existing and an unknown account get the same answer after the same minimum time', async () => {
    const user = await createUser(t);
    const timed = async (name: string) => {
      const started = performance.now();
      const res = await forgot(t, name).expect(202);
      return { body: res.body as unknown, text: res.text, ms: performance.now() - started };
    };
    const known = await timed(user.username);
    const unknown = await timed('boyle-biri-yok');
    expect(unknown.text).toBe(known.text);
    expect(known.ms).toBeGreaterThanOrEqual(FORGOT_MIN_RESPONSE_MS - 5);
    expect(unknown.ms).toBeGreaterThanOrEqual(FORGOT_MIN_RESPONSE_MS - 5);
    expect(await resetRows(user)).toHaveLength(1);
    expect(await outcomes(user)).toEqual(['queued']);
    const unknownAudit = await t.prisma.auditLog.findFirstOrThrow({ where: { action: 'auth.password.reset_requested', actorUsername: 'boyle-biri-yok' }, orderBy: { seq: 'desc' } });
    expect(unknownAudit).toMatchObject({ actorId: null, targetId: null, metadata: { outcome: 'no_account' } });
  });

  it('the e-mailed link sets a new password once, ends every session and expires after 30 minutes', async () => {
    const user = await createUser(t);
    const session = await activeSession(t, user);
    await forgot(t, user.email.toUpperCase()).expect(202); // by e-mail, case-insensitive
    const token = await tokenFromMail(user);
    const row = await t.prisma.passwordResetToken.findFirstOrThrow({ where: { userId: user.id }, orderBy: { createdAt: 'desc' } });
    expect(row.expiresAt.getTime() - row.createdAt.getTime()).toBe(30 * 60_000);
    expect(row.purpose).toBe('RESET');

    await completeReset(t, token, NEW_PASSWORD).expect(204);
    await request(t.http).get('/api/v1/auth/session').set('Cookie', `tayyar_session=${session.token}`).expect(401);
    await completeReset(t, token, `${NEW_PASSWORD} yine`).expect(400);
    await login(t, user.username, NEW_PASSWORD).expect(200);

    // A second link, used after 31 minutes, no longer works.
    await t.prisma.emailOutbox.updateMany({ where: { recipientId: user.id }, data: { createdAt: new Date(Date.now() - 86_400_000 - 1000) } });
    await forgot(t, user.username).expect(202);
    const late = await tokenFromMail(user);
    t.clock.advance(31 * 60_000);
    try {
      await completeReset(t, late, `${NEW_PASSWORD} geç`).expect(400);
    } finally {
      t.clock.advance(-31 * 60_000);
    }
  });

  it('a reset also ends the tokens and SSH keys someone may have added; a change with the current password keeps them; adding one e-mails the owner', async () => {
    const field = (data: Buffer) => Buffer.concat([Buffer.from([0, 0, 0, data.length]), data]);
    const sshKey = () => `ssh-ed25519 ${Buffer.concat([field(Buffer.from('ssh-ed25519')), field(randomBytes(32))]).toString('base64')}`;
    const user = await createUser(t);
    const s1 = as(t, await activeSession(t, user));
    const pat = (await s1.post('/api/v1/auth/tokens', { name: 'saldırgan', scopes: ['repository:read'], expiresInDays: 30 }).expect(201)).body.token as string;
    await s1.post('/api/v1/user/ssh-keys', { title: 'arka kapı', key: sshKey() }).expect(201);
    const added = await t.prisma.emailOutbox.findMany({ where: { recipientId: user.id, template: 'credential_added' }, orderBy: { createdAt: 'asc' } });
    expect(added.map((r) => (r.payload as { kind: string }).kind)).toEqual(['pat', 'ssh_key']);
    // the outbox is shared and sendNow takes the oldest rows: send until ours are out
    for (let i = 0; i < 20 && (await t.prisma.emailOutbox.count({ where: { recipientId: user.id, sentAt: null } })) > 0; i++) await sender.sendNow();
    const mails = smtp.received.filter((m) => m.to.includes(user.email)).map((m) => mailText(m.data));
    expect(mails.some((m) => m.includes('yeni bir kişisel erişim token\'ı eklendi: saldırgan'))).toBe(true);
    expect(mails.some((m) => m.includes('yeni bir SSH anahtarı eklendi: arka kapı (SHA256:'))).toBe(true);
    expect(mails.join('\n')).not.toContain(pat);
    // the token authenticates (403: no scope for this route), a revoked one does not (401)
    const withPat = () => request(t.http).get('/api/v1/user').set('Authorization', `Bearer ${pat}`);
    await withPat().expect(403);

    // changing the password with the current one keeps them (automation keeps working)
    await s1.post('/api/v1/auth/password/change', { currentPassword: PASSWORD, newPassword: NEW_PASSWORD }).expect(204);
    await withPat().expect(403);
    expect(await t.prisma.sshKey.count({ where: { userId: user.id } })).toBe(1);

    // a reset removes them
    await forgot(t, user.username).expect(202);
    await completeReset(t, await tokenFromMail(user), `${NEW_PASSWORD} sıfır`).expect(204);
    await withPat().expect(401);
    expect(await t.prisma.sshKey.count({ where: { userId: user.id } })).toBe(0);
    const audit = await t.prisma.auditLog.findFirstOrThrow({ where: { action: 'auth.password.reset', targetId: user.id } });
    expect(audit.metadata).toMatchObject({ revokedPats: 1, deletedSshKeys: [expect.stringMatching(/^SHA256:/)] });
  });

  it('per account: one e-mail per 15 minutes, five per day; still 202', async () => {
    const user = await createUser(t);
    await forgot(t, user.username).expect(202);
    await forgot(t, user.username).expect(202);
    expect(await resetRows(user)).toHaveLength(1);
    expect(await outcomes(user)).toEqual(['queued', 'account_limited']);

    // 16 minutes later another one may go.
    await t.prisma.emailOutbox.updateMany({ where: { recipientId: user.id }, data: { createdAt: new Date(Date.now() - 16 * 60_000) } });
    await forgot(t, user.username).expect(202);
    expect(await resetRows(user)).toHaveLength(2);

    // Five within the day: no more until the oldest is a day old.
    await t.prisma.emailOutbox.createMany({
      data: [3, 4, 5].map((h) => ({ template: 'password_reset', toAddress: user.email, recipientId: user.id, payload: {}, createdAt: new Date(Date.now() - h * 3_600_000) })),
    });
    await t.prisma.emailOutbox.updateMany({ where: { recipientId: user.id }, data: { createdAt: new Date(Date.now() - 2 * 3_600_000) } });
    await forgot(t, user.username).expect(202);
    expect(await resetRows(user)).toHaveLength(5);
    expect((await outcomes(user)).at(-1)).toBe('account_limited');
  });

  it('per IP: five requests a minute; the sixth is still 202 but sends nothing', async () => {
    const ip = randomIp();
    const users = await Promise.all(Array.from({ length: 6 }, () => createUser(t)));
    for (const u of users) await forgot(t, u.username, ip).expect(202);
    expect((await outcomes(users[4]!)).at(-1)).toBe('queued');
    expect(await outcomes(users[5]!)).toEqual(['ip_limited']);
    expect(await resetRows(users[5]!)).toHaveLength(0);
    // another IP is not affected
    await forgot(t, users[5]!.username).expect(202);
    expect(await resetRows(users[5]!)).toHaveLength(1);
  });

  it('suspended and not yet activated accounts get no e-mail', async () => {
    const suspended = await createUser(t, { status: 'SUSPENDED' });
    const pending = await createUser(t, { password: null });
    await forgot(t, suspended.username).expect(202);
    await forgot(t, pending.username).expect(202);
    expect(await resetRows(suspended)).toHaveLength(0);
    expect(await resetRows(pending)).toHaveLength(0);
    expect(await outcomes(suspended)).toEqual(['inactive']);
    expect(await outcomes(pending)).toEqual(['inactive']);
  });

  it('the request needs an allowed Origin and a valid body', async () => {
    await request(t.http).post('/api/v1/auth/password/forgot').set('Origin', 'https://evil.example').send({ login: 'x' }).expect(403);
    await request(t.http).post('/api/v1/auth/password/forgot').set('Origin', ORIGIN).send({ login: '' }).expect(400);
    await request(t.http).post('/api/v1/auth/password/forgot').set('Origin', ORIGIN).send({ login: 'x', extra: 1 }).expect(400);
  });
});
