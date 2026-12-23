import { CreateUserResponseSchema, IssuedLinkSchema } from '@tayyar/shared';
import type { User } from '../src/generated/prisma/client.js';
import { EmailSenderJobs } from '../src/modules/email/email-sender.jobs.js';
import { activeSession, as, completeReset, createTestApp, createUser, type TestApp } from './helpers/app.js';
import { lockOutbox, OUTBOX_LOCK_WAIT_MS } from './helpers/outbox-lock.js';
import { mailHeaderText, mailText, TestSmtpServer } from './helpers/smtp-server.js';

const NEW_PASSWORD = 'yeni hesap mavi deniz kıyısı';

/** ADR-053: activation and admin reset links go by e-mail when SMTP is set up. */
describe('Account links by e-mail (e2e)', () => {
  let smtp: TestSmtpServer;
  let t: TestApp;
  let off: TestApp;
  let sender: EmailSenderJobs;
  let admin: ReturnType<typeof as>;
  let offAdmin: ReturnType<typeof as>;
  // Shares the e-mail outbox with other files: one at a time.
  let unlock = (): void => undefined;

  beforeAll(async () => {
    unlock = await lockOutbox();
    smtp = await new TestSmtpServer().start();
    t = await createTestApp({ SMTP_HOST: '127.0.0.1', SMTP_PORT: smtp.port, SMTP_SECURITY: 'none', MAIL_FROM: 'git@example.invalid', SCHEDULER_ENABLED: false });
    off = await createTestApp({ SMTP_HOST: undefined, MAIL_FROM: undefined, SCHEDULER_ENABLED: false });
    sender = t.app.get(EmailSenderJobs);
    admin = as(t, await activeSession(t, await createUser(t, { role: 'ADMIN' })));
    offAdmin = as(off, await activeSession(off, await createUser(off, { role: 'ADMIN' })));
  }, OUTBOX_LOCK_WAIT_MS);

  afterAll(async () => {
    await t.close();
    await off.close();
    await smtp.stop();
    unlock();
  });

  const name = () => `davet-${Date.now().toString(36)}${Math.floor(Math.random() * 1e4)}`;
  const newUser = (app: ReturnType<typeof as>, body: object = {}) => {
    const username = name();
    return app.post('/api/v1/admin/users', { username, email: `${username}@example.test`, displayName: 'Davet Edilen', ...body });
  };
  const mailTo = async (email: string) => {
    await sender.sendNow();
    const mail = smtp.received.filter((m) => m.to.includes(email)).at(-1);
    if (!mail) throw new Error(`no e-mail to ${email}`);
    return { subject: mailHeaderText(mail.data, 'subject'), text: mailText(mail.data) };
  };
  const token = (text: string) => /setup-password#token=([A-Za-z0-9_-]{43})/.exec(text)![1]!;

  it('a new user gets the activation link by e-mail; the admin never sees it', async () => {
    const res = CreateUserResponseSchema.parse((await newUser(admin).expect(201)).body);
    expect(res.link).toMatchObject({ purpose: 'ACTIVATION', emailedTo: res.user.email, url: null });
    const row = await t.prisma.emailOutbox.findFirstOrThrow({ where: { recipientId: res.user.id } });
    expect(row).toMatchObject({ template: 'account_link', payload: { username: res.user.username, purpose: 'ACTIVATION', hours: 24 } });
    const mail = await mailTo(res.user.email);
    expect(mail.subject).toBe('Tayyar hesabınız oluşturuldu');
    expect(mail.text).toContain(`Kullanıcı adınız: ${res.user.username}`);
    await completeReset(t, token(mail.text), NEW_PASSWORD).expect(204);
    // Nothing secret in the audit trail.
    const audit = await t.prisma.auditLog.findFirstOrThrow({ where: { action: 'auth.activation_issued', targetId: res.user.id } });
    expect(audit.metadata).toMatchObject({ delivery: 'email' });
    expect(JSON.stringify(audit.metadata)).not.toContain(token(mail.text));
  });

  it('the admin may ask to see the link instead; then nothing is e-mailed', async () => {
    const res = CreateUserResponseSchema.parse((await newUser(admin, { delivery: 'link' }).expect(201)).body);
    expect(res.link.emailedTo).toBeNull();
    expect(res.link.url).toMatch(/\/setup-password#token=[A-Za-z0-9_-]{43}$/);
    expect(await t.prisma.emailOutbox.count({ where: { recipientId: res.user.id } })).toBe(0);
  });

  it('an admin reset of an activated user goes by e-mail and revokes the earlier link', async () => {
    const user: User = await createUser(t);
    const shown = IssuedLinkSchema.parse((await admin.post(`/api/v1/admin/users/${user.id}/password-reset`, { delivery: 'link' }).expect(201)).body);
    const sent = IssuedLinkSchema.parse((await admin.post(`/api/v1/admin/users/${user.id}/password-reset`).expect(201)).body);
    expect(sent).toMatchObject({ purpose: 'RESET', emailedTo: user.email, url: null });
    const mail = await mailTo(user.email);
    expect(mail.subject).toBe('Tayyar parola sıfırlama');
    expect(mail.text).toContain('Bir yönetici');
    await completeReset(t, new URL(shown.url!).hash.slice('#token='.length), NEW_PASSWORD).expect(400);
    await completeReset(t, token(mail.text), NEW_PASSWORD).expect(204);
  });

  it('without SMTP the link is shown; asking for e-mail is a 409', async () => {
    const res = CreateUserResponseSchema.parse((await newUser(offAdmin).expect(201)).body);
    expect(res.link).toMatchObject({ emailedTo: null });
    expect(res.link.url).toBeTruthy();
    expect((await newUser(offAdmin, { delivery: 'email' }).expect(409)).body.message).toBe('email_disabled');
    await newUser(offAdmin, { delivery: 'fax' }).expect(400);
  });
});
