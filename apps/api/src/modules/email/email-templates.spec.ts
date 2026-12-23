import { headerSafe, MAX_ATTEMPTS, nextAttemptAt, renderEmail } from './email-templates.js';
import { smtpErrorCode } from './email-sender.jobs.js';

const ctx = { publicUrl: 'https://git.example.com' };
const TOKEN = 'abcDEF123_-abcDEF123_-abcDEF123_-abcDEF12';

describe('e-mail templates (ADR-048 §4)', () => {
  it('headerSafe removes line breaks and control characters (header injection) and caps the length', () => {
    expect(headerSafe('Merhaba\r\nBcc: kurban@example.com')).toBe('Merhaba Bcc: kurban@example.com');
    expect(headerSafe('a\u0000b c\u0085d\te')).toBe('a b c d e');
    expect(headerSafe('x'.repeat(400))).toHaveLength(150);
    expect(headerSafe('x'.repeat(400)).endsWith('…')).toBe(true);
  });

  it('password reset: the link carries the token in the fragment; user content stays on one line', () => {
    const mail = renderEmail('password_reset', { username: 'ayse\r\nX-Injected: 1', minutes: 30 }, TOKEN, ctx);
    expect(mail.subject).toBe('Tayyar parola sıfırlama');
    expect(mail.text).toContain(`https://git.example.com/setup-password#token=${TOKEN}\n`);
    expect(mail.text).toContain('Merhaba ayse X-Injected: 1,');
    expect(mail.text).toContain('30 dakika');
    expect(mail.text).not.toMatch(/<[a-z]/i);
  });

  it('password reset refuses to render without a well-formed token', () => {
    expect(() => renderEmail('password_reset', { username: 'a' }, null, ctx)).toThrow();
    expect(() => renderEmail('password_reset', { username: 'a' }, 'short', ctx)).toThrow();
    expect(() => renderEmail('password_reset', { username: 'a' }, `${TOKEN}\nevil`, ctx)).toThrow();
  });

  it('account link (ADR-053): activation names the user name, reset says an admin started it', () => {
    const act = renderEmail('account_link', { username: 'ayse\nBcc: x', purpose: 'ACTIVATION', hours: 24 }, TOKEN, ctx);
    expect(act.subject).toBe('Tayyar hesabınız oluşturuldu');
    expect(act.text).toContain('Kullanıcı adınız: ayse Bcc: x\n');
    expect(act.text).toContain(`https://git.example.com/setup-password#token=${TOKEN}\n`);
    expect(act.text).toContain('24 saat');
    const reset = renderEmail('account_link', { username: 'ayse', purpose: 'RESET', hours: 24 }, TOKEN, ctx);
    expect(reset.subject).toBe('Tayyar parola sıfırlama');
    expect(reset.text).toContain('Bir yönetici');
    expect(() => renderEmail('account_link', { username: 'a', purpose: 'OTHER' }, TOKEN, ctx)).toThrow();
    expect(() => renderEmail('account_link', { username: 'a', purpose: 'ACTIVATION' }, null, ctx)).toThrow();
  });

  it('credential added (security review W3): says what was added, on one line, and how to take the account back', () => {
    const pat = renderEmail('credential_added', { username: 'ayse', kind: 'pat', name: 'ci\r\nBcc: x@evil.test' }, null, ctx);
    expect(pat.subject).toBe("Tayyar hesabınıza yeni erişim token'ı eklendi");
    expect(pat.text).toContain("yeni bir kişisel erişim token'ı eklendi: ci Bcc: x@evil.test\n");
    expect(pat.text).toContain(`${ctx.publicUrl}/forgot-password`);
    expect(renderEmail('credential_added', { username: 'ayse', kind: 'ssh_key', name: 'laptop (SHA256:abc)' }, null, ctx).text).toContain('yeni bir SSH anahtarı eklendi: laptop (SHA256:abc)');
    expect(() => renderEmail('credential_added', { username: 'ayse', kind: 'password', name: 'x' }, null, ctx)).toThrow();
  });

  it('password set by an administrator (ADR-077): no password in it, says what happened', () => {
    const changed = renderEmail('password_set', { username: 'ayse', activated: false }, null, ctx);
    expect(changed.subject).toBe('Tayyar parolanızı bir yönetici belirledi');
    expect(changed.text).toContain('parolasını değiştirdi. Açık oturumlarınız kapatıldı');
    expect(changed.text).toContain(`${ctx.publicUrl}/settings/security`);
    const activated = renderEmail('password_set', { username: 'ayse', activated: true }, null, ctx);
    expect(activated.text).toContain('hesabınız etkinleşti');
    expect(activated.text).toContain(`${ctx.publicUrl}/login`);
  });

  it('admin test e-mail', () => {
    const mail = renderEmail('admin_test', { username: 'yonetici' }, null, ctx);
    expect(mail.subject).toBe('Tayyar test e-postası');
    expect(mail.text).toContain('Merhaba yonetici,');
  });

  it('system alert: fixed text from kind, severity and numbers (ADR-056 §7)', () => {
    const base = { username: 'yonetici', kind: 'storage', severity: 'critical', openedAt: '2026-12-08T09:30:00Z', details: { usedPercent: 91.5, storageFull: false } };
    const opened = renderEmail('system_alert', { ...base, event: 'opened' }, null, ctx);
    expect(opened.subject).toBe('[Tayyar] Alarm (kritik): Disk doluluğu');
    expect(opened.text).toContain('Git deposu diski %91,5 dolu (kritik eşik %90).');
    expect(opened.text).toContain('Açıldığı zaman: 8.12.2026 12:30');
    expect(opened.text).toContain(`${ctx.publicUrl}/admin`);
    expect(renderEmail('system_alert', { ...base, event: 'escalated' }, null, ctx).subject).toBe('[Tayyar] Alarm kritik: Disk doluluğu');
    expect(renderEmail('system_alert', { ...base, event: 'reminder' }, null, ctx).subject).toBe('[Tayyar] Alarm sürüyor: Disk doluluğu');
    const resolved = renderEmail('system_alert', { ...base, event: 'resolved' }, null, ctx);
    expect(resolved.subject).toBe('[Tayyar] Alarm kapandı: Disk doluluğu');
    expect(resolved.text).toContain('Disk doluluğu: sorun giderildi.');
    const backup = renderEmail('system_alert', { ...base, kind: 'backup', severity: 'warning', event: 'opened', details: { lastSuccessAt: null, maxAgeHours: 26 } }, null, ctx);
    expect(backup.text).toContain('Henüz başarılı yedek yok.');
  });

  it('system alert: refuses unknown kinds, events and free text in details', () => {
    const base = { username: 'yonetici', kind: 'storage', severity: 'warning', event: 'opened', openedAt: '2026-12-08T09:30:00Z', details: {} };
    expect(() => renderEmail('system_alert', { ...base, kind: 'other' }, null, ctx)).toThrow();
    expect(() => renderEmail('system_alert', { ...base, event: 'other' }, null, ctx)).toThrow();
    expect(() => renderEmail('system_alert', { ...base, openedAt: 'x' }, null, ctx)).toThrow();
    expect(() => renderEmail('system_alert', { ...base, details: { usedPercent: '<b>' } }, null, ctx)).toThrow();
  });

  it('retries after 1, 5, 15 and 30 minutes, then gives up after the 5th attempt', () => {
    const now = new Date('2026-12-07T10:00:00Z');
    const waits = [1, 2, 3, 4].map((n) => (nextAttemptAt(n, now)!.getTime() - now.getTime()) / 60_000);
    expect(waits).toEqual([1, 5, 15, 30]);
    expect(MAX_ATTEMPTS).toBe(5);
    expect(nextAttemptAt(5, now)).toBeNull();
  });

  it('SMTP error codes keep only the code and status, never the server text', () => {
    expect(smtpErrorCode(Object.assign(new Error('550 5.1.1 <ali@example.com> unknown'), { code: 'EENVELOPE', responseCode: 550 }))).toBe('EENVELOPE:550');
    expect(smtpErrorCode(Object.assign(new Error('connect ECONNREFUSED'), { code: 'ESOCKET' }))).toBe('ESOCKET');
    expect(smtpErrorCode({ code: 'bad code with spaces', responseCode: 9999 })).toBe('ERROR');
    expect(smtpErrorCode(null)).toBe('ERROR');
  });
});

describe('notification e-mail template', () => {
  const base = { type: 'pull_request.merged', repository: 'ekip/odeme', number: 12, title: 'Kart ödemesi\r\nBcc: x@y.z', actor: 'mehmet', username: 'ayse' };

  it('one sentence per type, a link to the pull request, the title on one line', () => {
    const mail = renderEmail('notification', base, null, ctx);
    expect(mail.subject).toBe('[ekip/odeme] #12 Kart ödemesi Bcc: x@y.z');
    expect(mail.text).toContain('mehmet bir pull request\'i birleştirdi.');
    expect(mail.text).toContain('https://git.example.com/ekip/odeme/pull/12\n');
    expect(mail.text).toContain('Pull request: #12 Kart ödemesi Bcc: x@y.z\n');
  });

  it('issue notifications link to the issue and never carry comment text', () => {
    const mail = renderEmail('notification', { ...base, type: 'issue.commented', body: 'gizli yorum' }, null, ctx);
    expect(mail.text).toContain('mehmet bir issue\'ya yorum yaptı.');
    expect(mail.text).toContain('Issue: #12 Kart ödemesi Bcc: x@y.z\n');
    expect(mail.text).toContain('https://git.example.com/ekip/odeme/issues/12\n');
    expect(mail.text).not.toContain('gizli yorum');
    expect(renderEmail('notification', { ...base, type: 'issue.assigned' }, null, ctx).text).toContain('mehmet size bir issue atadı.');
  });

  it('refuses unknown types and malformed repository or number', () => {
    expect(() => renderEmail('notification', { ...base, type: 'pull_request.deleted' }, null, ctx)).toThrow();
    expect(() => renderEmail('notification', { ...base, repository: '../../evil' }, null, ctx)).toThrow();
    expect(() => renderEmail('notification', { ...base, number: 0 }, null, ctx)).toThrow();
  });

  describe('in English (ADR-084)', () => {
    const enCtx = { ...ctx, locale: 'en' as const };
    const TOKEN = 'A'.repeat(43);
    const cases: [string, ReturnType<typeof renderEmail>][] = [
      ['password_reset', renderEmail('password_reset', { username: 'ayse', minutes: 30 }, TOKEN, enCtx)],
      ['activation', renderEmail('account_link', { username: 'ayse', purpose: 'ACTIVATION', hours: 24 }, TOKEN, enCtx)],
      ['admin reset', renderEmail('account_link', { username: 'ayse', purpose: 'RESET', hours: 24 }, TOKEN, enCtx)],
      ['password_set', renderEmail('password_set', { username: 'ayse', activated: true }, null, enCtx)],
      ['credential_added', renderEmail('credential_added', { username: 'ayse', kind: 'ssh_key', name: 'laptop' }, null, enCtx)],
      ['comment', renderEmail('notification', { username: 'ayse', actor: 'mehmet', type: 'pull_request.commented', repository: 'ekip/site', number: 4, title: 'Login' }, null, enCtx)],
      ['ci', renderEmail('notification', { username: 'ayse', type: 'ci.run_failed', repository: 'ekip/site', number: 9, title: 'abc123 Fix', branch: 'main' }, null, enCtx)],
      ['security', renderEmail('notification', { username: 'ayse', type: 'repository.security_alert', repository: 'ekip/site', number: 2, title: 'lodash, minimist' }, null, enCtx)],
      ['alert', renderEmail('system_alert', { username: 'yonetici', kind: 'repo_integrity', severity: 'critical', event: 'opened', openedAt: '2026-12-08T09:30:00Z', details: { corrupt: 2 } }, null, enCtx)],
      ['admin_test', renderEmail('admin_test', { username: 'yonetici' }, null, enCtx)],
    ];

    it.each(cases)('%s: English text, no Turkish letters, the English signature', (_name, mail) => {
      expect(`${mail.subject}\n${mail.text}`).not.toMatch(/[çğıöşüÇĞİÖŞÜ]/);
      expect(mail.text).toContain('Hello ');
      expect(mail.text).toContain('This e-mail was sent automatically; please do not reply.');
    });

    it('keeps the links and the values', () => {
      expect(cases[0]![1].text).toContain(`${ctx.publicUrl}/setup-password#token=${TOKEN}`);
      expect(cases[5]![1]).toMatchObject({ subject: '[ekip/site] #4 Login' });
      expect(cases[5]![1].text).toContain('mehmet commented on a pull request.');
      expect(cases[6]![1].text).toContain('The CI run on the branch main failed.');
      expect(cases[7]![1].subject).toBe('[ekip/site] 2 new security alerts');
      expect(cases[8]![1].subject).toBe('[Tayyar] Alert (critical): Repository integrity');
      expect(cases[8]![1].text).toContain('found damage in 2 repositories');
    });

    it('Turkish stays the default when no language is given', () => {
      expect(renderEmail('admin_test', { username: 'yonetici' }, null, ctx).subject).toBe('Tayyar test e-postası');
    });
  });
});
