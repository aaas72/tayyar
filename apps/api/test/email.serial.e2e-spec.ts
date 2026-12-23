import type { User } from '../src/generated/prisma/client.js';
import { EmailOutboxService } from '../src/modules/email/email-outbox.service.js';
import { EmailSenderJobs } from '../src/modules/email/email-sender.jobs.js';
import { activeSession, as, createTestApp, createUser, type TestApp } from './helpers/app.js';
import { lockOutbox, OUTBOX_LOCK_WAIT_MS } from './helpers/outbox-lock.js';
import { mailHeader, mailText, TestSmtpServer } from './helpers/smtp-server.js';

const TOKEN = 'Zx9_resetTOKEN-value_0123456789abcdefABCDEF';

/** ADR-048 §1–3, §7: outbox, real SMTP delivery, retries, bodies removed after sending. */
describe('E-mail outbox and sender (e2e)', () => {
  let smtp: TestSmtpServer;
  let t: TestApp;
  let off: TestApp;
  let outbox: EmailOutboxService;
  let sender: EmailSenderJobs;
  let admin: User;

  // Shares the e-mail outbox with other files: one at a time.
  let unlock = (): void => undefined;

  beforeAll(async () => {
    unlock = await lockOutbox();
    smtp = await new TestSmtpServer().start();
    t = await createTestApp({ SMTP_HOST: '127.0.0.1', SMTP_PORT: smtp.port, SMTP_SECURITY: 'none', MAIL_FROM: 'git@example.invalid', SCHEDULER_ENABLED: false });
    off = await createTestApp({ SMTP_HOST: undefined, MAIL_FROM: undefined, SCHEDULER_ENABLED: false });
    outbox = t.app.get(EmailOutboxService);
    sender = t.app.get(EmailSenderJobs);
    admin = await createUser(t, { role: 'ADMIN' });
    own.add(admin.id);
  }, OUTBOX_LOCK_WAIT_MS);

  afterAll(async () => {
    await t.close();
    await off.close();
    await smtp.stop();
    unlock();
  });

  /** Users of this file. Only their rows are sent here: files without the outbox lock queue e-mail meanwhile (e.g. "credential added"). */
  const own = new Set<string>();
  const ownUser = async (opts?: Parameters<typeof createUser>[1]) => {
    const u = await createUser(t, opts);
    own.add(u.id);
    return u;
  };
  /** Sends due rows of this file's users: other pending rows are moved an hour ahead first. */
  const send = async () => {
    await t.prisma.emailOutbox.updateMany({
      where: { status: 'PENDING', OR: [{ recipientId: null }, { recipientId: { notIn: [...own] } }] },
      data: { nextAttemptAt: new Date(Date.now() + 3_600_000) },
    });
    return sender.sendNow();
  };

  const queue = async (user: User, secret?: string) => {
    await t.prisma.$transaction((tx) =>
      outbox.enqueue(tx, { template: secret ? 'password_reset' : 'admin_test', to: user.email, recipientId: user.id, payload: { username: user.username, minutes: 30 }, secret }),
    );
    return t.prisma.emailOutbox.findFirstOrThrow({ where: { recipientId: user.id }, orderBy: { createdAt: 'desc' } });
  };
  const received = (to: string) => smtp.received.filter((m) => m.to.includes(to));

  it('admin test e-mail: queued with an audit record, delivered over SMTP, then the body is gone', async () => {
    const s = as(t, await activeSession(t, admin));
    const res = await s.post('/api/v1/admin/system/test-email').expect(202);
    expect(res.body).toEqual({ queued: true, to: admin.email });
    const row = await t.prisma.emailOutbox.findFirstOrThrow({ where: { recipientId: admin.id, template: 'admin_test' } });
    expect(row).toMatchObject({ status: 'PENDING', toAddress: admin.email, payload: { username: admin.username } });
    expect(await t.prisma.auditLog.count({ where: { action: 'admin.email.test', actorId: admin.id } })).toBe(1);

    expect((await send()).sent).toBeGreaterThanOrEqual(1);
    const [mail] = received(admin.email);
    expect(mail!.from).toBe('git@example.invalid');
    expect(mailHeader(mail!.data, 'Content-Type')).toMatch(/^text\/plain; charset=utf-8/);
    expect(mailHeader(mail!.data, 'From')).toBe('Tayyar <git@example.invalid>');
    expect(mailText(mail!.data)).toContain(`Merhaba ${admin.username},`);
    const after = await t.prisma.emailOutbox.findUniqueOrThrow({ where: { id: row.id } });
    expect(after).toMatchObject({ status: 'SENT', attempts: 1, payload: null, secret: null, lastError: null });
    expect(after.sentAt).not.toBeNull();
  });

  it('goes out in the recipient\'s language (ADR-084); Turkish without one', async () => {
    const english = await ownUser();
    await t.prisma.user.update({ where: { id: english.id }, data: { locale: 'en' } });
    const turkish = await ownUser();
    await queue(english);
    await queue(turkish);
    await send();
    expect(mailText(received(english.email)[0]!.data)).toContain('This e-mail was sent from the administration panel as a test.');
    expect(mailText(received(turkish.email)[0]!.data)).toContain('Bu e-posta yönetim panelinden test için gönderildi.');
  });

  it('the reset token is encrypted in the outbox and only appears in the delivered link', async () => {
    const user = await ownUser();
    const row = await queue(user, TOKEN);
    expect(row.secret).not.toBeNull();
    expect(Buffer.from(row.secret!).includes(Buffer.from(TOKEN))).toBe(false);
    expect(JSON.stringify(row.payload)).not.toContain(TOKEN);
    await send();
    const text = mailText(received(user.email)[0]!.data);
    expect(text).toContain(`/setup-password#token=${TOKEN}`);
    expect(await t.prisma.emailOutbox.findUniqueOrThrow({ where: { id: row.id } })).toMatchObject({ status: 'SENT', secret: null });
  });

  it('a temporary refusal (4xx) is retried after a minute and then delivered', async () => {
    const user = await ownUser();
    const row = await queue(user);
    smtp.rejectNext(451);
    const before = Date.now();
    await send();
    const failed = await t.prisma.emailOutbox.findUniqueOrThrow({ where: { id: row.id } });
    expect(failed).toMatchObject({ status: 'PENDING', attempts: 1, lastError: 'EENVELOPE:451' });
    expect(failed.nextAttemptAt.getTime() - before).toBeGreaterThanOrEqual(55_000);
    expect(failed.nextAttemptAt.getTime() - before).toBeLessThan(70_000);
    // not due yet: nothing happens
    await send();
    expect(received(user.email)).toHaveLength(0);
    await t.prisma.emailOutbox.update({ where: { id: row.id }, data: { nextAttemptAt: new Date(Date.now() - 1000) } });
    await send();
    expect(received(user.email)).toHaveLength(1);
    expect(await t.prisma.emailOutbox.findUniqueOrThrow({ where: { id: row.id } })).toMatchObject({ status: 'SENT', attempts: 2, lastError: null });
  });

  it('after five failed attempts the row is FAILED and keeps no body', async () => {
    const user = await ownUser();
    const row = await queue(user, TOKEN);
    for (let i = 1; i <= 5; i++) {
      smtp.rejectNext(421);
      await t.prisma.emailOutbox.update({ where: { id: row.id }, data: { nextAttemptAt: new Date(Date.now() - 1000) } });
      await send();
      const now = await t.prisma.emailOutbox.findUniqueOrThrow({ where: { id: row.id } });
      expect(now.attempts).toBe(i);
      expect(now.status).toBe(i < 5 ? 'PENDING' : 'FAILED');
    }
    expect(await t.prisma.emailOutbox.findUniqueOrThrow({ where: { id: row.id } })).toMatchObject({ payload: null, secret: null, lastError: 'EENVELOPE:421' });
    expect(received(user.email)).toHaveLength(0);
  });

  it('a permanent refusal (5xx) fails at once', async () => {
    const user = await ownUser();
    const row = await queue(user);
    smtp.rejectNext(550);
    await send();
    expect(await t.prisma.emailOutbox.findUniqueOrThrow({ where: { id: row.id } })).toMatchObject({ status: 'FAILED', attempts: 1, lastError: 'EENVELOPE:550', payload: null });
  });

  it('nothing is sent to a suspended account', async () => {
    const user = await ownUser();
    const row = await queue(user, TOKEN);
    await t.prisma.user.update({ where: { id: user.id }, data: { status: 'SUSPENDED' } });
    await send();
    expect(received(user.email)).toHaveLength(0);
    expect(await t.prisma.emailOutbox.findUniqueOrThrow({ where: { id: row.id } })).toMatchObject({ status: 'FAILED', lastError: 'recipient_inactive', secret: null });
  });

  it('a sent row cannot keep its body (database constraint)', async () => {
    const user = await ownUser();
    const row = await queue(user);
    await expect(t.prisma.emailOutbox.update({ where: { id: row.id }, data: { status: 'SENT', sentAt: new Date() } })).rejects.toThrow(/email_outbox_sent_check/);
  });

  it('with e-mail off nothing is queued and the test e-mail answers 409', async () => {
    const offAdmin = await createUser(off, { role: 'ADMIN' });
    const s = as(off, await activeSession(off, offAdmin));
    expect((await s.post('/api/v1/admin/system/test-email').expect(409)).body.message).toBe('email_disabled');
    const offOutbox = off.app.get(EmailOutboxService);
    expect(offOutbox.enabled).toBe(false);
    await expect(off.prisma.$transaction((tx) => offOutbox.enqueue(tx, { template: 'admin_test', to: offAdmin.email, recipientId: offAdmin.id, payload: {} }))).resolves.toBe(false);
    expect(await off.prisma.emailOutbox.count({ where: { recipientId: offAdmin.id } })).toBe(0);
  });

  it('only ADMIN may send a test e-mail', async () => {
    for (const role of ['AUDITOR', 'USER'] as const) {
      const u = await createUser(t, { role });
      await as(t, await activeSession(t, u)).post('/api/v1/admin/system/test-email').expect(403);
    }
  });
});
