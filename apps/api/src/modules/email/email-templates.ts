/**
 * Plain-text e-mail templates (ADR-048 §4). Subjects and bodies are fixed
 * text in the recipient's language (Turkish or English, ADR-084); the only
 * user content allowed in is a user name, a repository name and a pull
 * request title, never comment text or code.
 */
import { AlertDetailsSchema, AlertKindSchema, AlertSeveritySchema, alertDescription, alertTitle, type Locale, type NotificationType } from '@tayyar/shared';

export const EMAIL_TEMPLATES = ['password_reset', 'account_link', 'admin_test', 'notification', 'system_alert', 'credential_added', 'password_set'] as const;
export type EmailTemplate = (typeof EMAIL_TEMPLATES)[number];

export const isEmailTemplate = (v: string): v is EmailTemplate => (EMAIL_TEMPLATES as readonly string[]).includes(v);

export interface RenderedEmail {
  subject: string;
  text: string;
}

export interface RenderContext {
  /** e.g. https://git.example.com, no trailing slash */
  publicUrl: string;
  /** the recipient's language; Turkish when unknown */
  locale?: Locale;
}

const SUBJECT_MAX = 150;
const VALUE_MAX = 200;

/**
 * A header value: control characters (CR and LF included, the header
 * injection vector) become spaces, runs of spaces collapse, length capped.
 */
export function headerSafe(value: string, max = SUBJECT_MAX): string {
  // eslint-disable-next-line no-control-regex
  const flat = value.replace(/[\u0000-\u001f\u007f-\u009f\u2028\u2029]/g, ' ').replace(/\s+/g, ' ').trim();
  return flat.length > max ? `${flat.slice(0, max - 1)}…` : flat;
}

/** A user-supplied value inside the body: one line, no control characters. */
export const lineSafe = (value: unknown): string => headerSafe(typeof value === 'string' ? value : '', VALUE_MAX);

/** One sentence per notification type (ADR-042 §11); comment text never goes in. */
const NOTIFICATION_VERBS: Record<NotificationType, string> = {
  'pull_request.review_requested': 'sizden bir pull request\'i incelemenizi istedi.',
  'pull_request.commented': 'bir pull request\'e yorum yaptı.',
  'pull_request.merged': 'bir pull request\'i birleştirdi.',
  'pull_request.closed': 'bir pull request\'i kapattı.',
  'pull_request.approved': 'bir pull request\'i onayladı.',
  'pull_request.changes_requested': 'bir pull request\'te değişiklik istedi.',
  'pull_request.reviewed': 'bir pull request\'i inceledi.',
  'pull_request.mentioned': 'bir pull request\'te sizden bahsetti.',
  'issue.assigned': 'size bir issue atadı.',
  'issue.commented': 'bir issue\'ya yorum yaptı.',
  'issue.closed': 'bir issue\'yu kapattı.',
  'issue.reopened': 'bir issue\'yu yeniden açtı.',
  'issue.mentioned': 'bir issue\'da sizden bahsetti.',
  'ci.run_failed': 'CI çalıştırması başarısız oldu.',
  'repository.security_alert': 'bağımlılıklarında yüksek ya da kritik önemde yeni güvenlik açığı bulundu.',
};

const NOTIFICATION_VERBS_EN: Record<NotificationType, string> = {
  'pull_request.review_requested': 'asked you to review a pull request.',
  'pull_request.commented': 'commented on a pull request.',
  'pull_request.merged': 'merged a pull request.',
  'pull_request.closed': 'closed a pull request.',
  'pull_request.approved': 'approved a pull request.',
  'pull_request.changes_requested': 'requested changes on a pull request.',
  'pull_request.reviewed': 'reviewed a pull request.',
  'pull_request.mentioned': 'mentioned you in a pull request.',
  'issue.assigned': 'assigned an issue to you.',
  'issue.commented': 'commented on an issue.',
  'issue.closed': 'closed an issue.',
  'issue.reopened': 'reopened an issue.',
  'issue.mentioned': 'mentioned you in an issue.',
  'ci.run_failed': 'CI run failed.',
  'repository.security_alert': 'has new high or critical vulnerabilities in its dependencies.',
};

const SIGNATURE = '\n\n-- \nTayyar\nBu e-posta otomatik gönderildi; yanıtlamayın.\n';
const SIGNATURE_EN = '\n\n-- \nTayyar\nThis e-mail was sent automatically; please do not reply.\n';

/**
 * Renders one e-mail. `secret` is the decrypted secret of the outbox row
 * (the reset token); it only ever appears in the link.
 */
export function renderEmail(template: EmailTemplate, payload: Record<string, unknown>, secret: string | null, ctx: RenderContext): RenderedEmail {
  const en = ctx.locale === 'en';
  switch (template) {
    case 'password_reset': {
      if (!secret || !/^[A-Za-z0-9_-]{16,128}$/.test(secret)) throw new Error('password_reset needs a token');
      const minutes = Number(payload.minutes) > 0 ? Number(payload.minutes) : 30;
      if (en) {
        return {
          subject: 'Tayyar password reset',
          text:
            `Hello ${lineSafe(payload.username)},\n\n` +
            `A password reset was requested for your Tayyar account. Set a new password within ${minutes} minutes at this link:\n\n` +
            `${ctx.publicUrl}/setup-password#token=${secret}\n\n` +
            'The link works once. When your password changes, all your sessions end and your access tokens and SSH keys are deleted.\n' +
            'If you did not ask for this, ignore this e-mail; your password does not change.' +
            SIGNATURE_EN,
        };
      }
      return {
        subject: 'Tayyar parola sıfırlama',
        text:
          `Merhaba ${lineSafe(payload.username)},\n\n` +
          `Tayyar hesabınız için parola sıfırlama istendi. Yeni parolanızı ${minutes} dakika içinde aşağıdaki bağlantıdan belirleyin:\n\n` +
          `${ctx.publicUrl}/setup-password#token=${secret}\n\n` +
          'Bağlantı yalnızca bir kez kullanılabilir. Parolanız değişince tüm oturumlarınız kapanır, erişim token\'larınız ve SSH anahtarlarınız silinir.\n' +
          'Bu isteği siz yapmadıysanız e-postayı yok sayın; parolanız değişmez.' +
          SIGNATURE,
      };
    }
    case 'account_link': {
      // Activation of a new account, or a reset an administrator started (ADR-053).
      if (!secret || !/^[A-Za-z0-9_-]{16,128}$/.test(secret)) throw new Error('account_link needs a token');
      const hours = Number(payload.hours) > 0 ? Number(payload.hours) : 24;
      const link = `${ctx.publicUrl}/setup-password#token=${secret}`;
      const username = lineSafe(payload.username);
      if (en) {
        if (payload.purpose === 'ACTIVATION') {
          return {
            subject: 'Your Tayyar account has been created',
            text:
              `Hello ${username},\n\n` +
              `A Tayyar account has been created for you. Your username: ${username}\n\n` +
              `Set your password within ${hours} hours at this link, then sign in with this username and password:\n\n` +
              `${link}\n\n` +
              'The link works once. If it expires, ask your administrator for a new one.' +
              SIGNATURE_EN,
          };
        }
        if (payload.purpose !== 'RESET') throw new Error('bad account_link purpose');
        return {
          subject: 'Tayyar password reset',
          text:
            `Hello ${username},\n\n` +
            `An administrator created a password reset link for your Tayyar account. Set a new password within ${hours} hours at this link:\n\n` +
            `${link}\n\n` +
            'The link works once. When your password changes, all your sessions end and your access tokens and SSH keys are deleted.\n' +
            'If you did not expect this, tell your administrator.' +
            SIGNATURE_EN,
        };
      }
      if (payload.purpose === 'ACTIVATION') {
        return {
          subject: 'Tayyar hesabınız oluşturuldu',
          text:
            `Merhaba ${username},\n\n` +
            `Sizin için bir Tayyar hesabı oluşturuldu. Kullanıcı adınız: ${username}\n\n` +
            `Parolanızı ${hours} saat içinde aşağıdaki bağlantıdan belirleyin, sonra bu kullanıcı adı ve parolayla giriş yapın:\n\n` +
            `${link}\n\n` +
            'Bağlantı yalnızca bir kez kullanılabilir. Süresi geçerse yöneticinizden yeni bağlantı isteyin.' +
            SIGNATURE,
        };
      }
      if (payload.purpose !== 'RESET') throw new Error('bad account_link purpose');
      return {
        subject: 'Tayyar parola sıfırlama',
        text:
          `Merhaba ${username},\n\n` +
          `Bir yönetici Tayyar hesabınız için parola sıfırlama bağlantısı oluşturdu. Yeni parolanızı ${hours} saat içinde aşağıdaki bağlantıdan belirleyin:\n\n` +
          `${link}\n\n` +
          'Bağlantı yalnızca bir kez kullanılabilir. Parolanız değişince tüm oturumlarınız kapanır, erişim token\'larınız ve SSH anahtarlarınız silinir.\n' +
          'Bunu beklemiyorsanız yöneticinize haber verin.' +
          SIGNATURE,
      };
    }
    case 'password_set': {
      // ADR-077: an administrator set the password; the password is never in the e-mail.
      const username = lineSafe(payload.username);
      if (en) {
        return {
          subject: 'An administrator set your Tayyar password',
          text:
            `Hello ${username},\n\n` +
            (payload.activated === true
              ? `An administrator set a password for your Tayyar account; your account is now active. Get the password from your administrator and sign in at ${ctx.publicUrl}/login.\n\n`
              : 'An administrator changed the password of your Tayyar account. Your open sessions were ended; get the new password from your administrator.\n\n') +
            `After signing in you can change it yourself under Settings → Security (${ctx.publicUrl}/settings/security).\n` +
            'If you did not expect this, tell your administrator.' +
            SIGNATURE_EN,
        };
      }
      return {
        subject: 'Tayyar parolanızı bir yönetici belirledi',
        text:
          `Merhaba ${username},\n\n` +
          (payload.activated === true
            ? `Bir yönetici Tayyar hesabınız için parola belirledi; hesabınız etkinleşti. Parolanızı yöneticinizden öğrenin ve ${ctx.publicUrl}/login adresinden giriş yapın.\n\n`
            : 'Bir yönetici Tayyar hesabınızın parolasını değiştirdi. Açık oturumlarınız kapatıldı; yeni parolayı yöneticinizden öğrenin.\n\n') +
          `Giriş yaptıktan sonra parolanızı Ayarlar → Güvenlik sayfasından kendiniz değiştirebilirsiniz (${ctx.publicUrl}/settings/security).\n` +
          'Bunu beklemiyorsanız yöneticinize haber verin.' +
          SIGNATURE,
      };
    }
    case 'credential_added': {
      // Security review 2026-12 (W3): a stolen session must not add a way back in unnoticed.
      const kind = payload.kind === 'pat' ? 'kişisel erişim token\'ı' : payload.kind === 'ssh_key' ? 'SSH anahtarı' : null;
      if (!kind) throw new Error('bad credential_added kind');
      if (en) {
        const what = payload.kind === 'pat' ? 'personal access token' : 'SSH key';
        return {
          subject: `A new ${payload.kind === 'pat' ? 'access token' : 'SSH key'} was added to your Tayyar account`,
          text:
            `Hello ${lineSafe(payload.username)},\n\n` +
            `A new ${what} was added to your account: ${lineSafe(payload.name)}\n\n` +
            `If this was you, there is nothing to do.\n` +
            `If it was not, reset your password now (${ctx.publicUrl}/forgot-password): a reset ends all your sessions and deletes your tokens and SSH keys. Then tell your administrator.` +
            SIGNATURE_EN,
        };
      }
      return {
        subject: `Tayyar hesabınıza yeni ${payload.kind === 'pat' ? 'erişim token\'ı' : 'SSH anahtarı'} eklendi`,
        text:
          `Merhaba ${lineSafe(payload.username)},\n\n` +
          `Hesabınıza yeni bir ${kind} eklendi: ${lineSafe(payload.name)}\n\n` +
          `Bunu siz yaptıysanız bir şey yapmanız gerekmez.\n` +
          `Siz yapmadıysanız hemen parolanızı sıfırlayın (${ctx.publicUrl}/forgot-password): sıfırlama tüm oturumlarınızı kapatır, token'larınızı ve SSH anahtarlarınızı siler. Ardından yöneticinize haber verin.` +
          SIGNATURE,
      };
    }
    case 'notification': {
      const verb = ((en ? NOTIFICATION_VERBS_EN : NOTIFICATION_VERBS) as Record<string, string | undefined>)[String(payload.type)];
      if (!verb) throw new Error('unknown notification type');
      const repo = lineSafe(payload.repository);
      const number = Number(payload.number);
      if (!/^[a-z0-9._-]+\/[a-z0-9._-]+$/.test(repo) || !Number.isInteger(number) || number < 1) throw new Error('bad notification payload');
      const title = lineSafe(payload.title);
      if (payload.type === 'repository.security_alert') {
        // ADR-074 §8: how many and which packages; no advisory text
        if (en) {
          return {
            subject: headerSafe(`[${repo}] ${number} new security ${number === 1 ? 'alert' : 'alerts'}`),
            text:
              `Hello ${lineSafe(payload.username)},\n\n` +
              `The repository ${repo} ${verb}\n\n` +
              `Packages: ${title}\n` +
              `View: ${ctx.publicUrl}/${repo}/security\n\n` +
              'You can turn these e-mails off under Settings → Notifications.' +
              SIGNATURE_EN,
          };
        }
        return {
          subject: headerSafe(`[${repo}] ${number} yeni güvenlik uyarısı`),
          text:
            `Merhaba ${lineSafe(payload.username)},\n\n` +
            `${repo} deposunun ${verb}\n\n` +
            `Paketler: ${title}\n` +
            `Görüntülemek için: ${ctx.publicUrl}/${repo}/security\n\n` +
            'Bu e-postaları Ayarlar → Bildirimler sayfasından kapatabilirsiniz.' +
            SIGNATURE,
        };
      }
      if (String(payload.type).startsWith('ci.')) {
        if (en) {
          return {
            subject: headerSafe(`[${repo}] CI #${number} failed: ${title}`),
            text:
              `Hello ${lineSafe(payload.username)},\n\n` +
              `The CI run on the branch ${lineSafe(payload.branch)} failed.\n\n` +
              `Commit: ${title}\n` +
              `Repository: ${repo}\n` +
              `View: ${ctx.publicUrl}/${repo}/ci/runs/${number}\n\n` +
              'You can turn these e-mails off under Settings → Notifications.' +
              SIGNATURE_EN,
          };
        }
        return {
          subject: headerSafe(`[${repo}] CI #${number} başarısız: ${title}`),
          text:
            `Merhaba ${lineSafe(payload.username)},\n\n` +
            `${lineSafe(payload.branch)} dalındaki ${verb}\n\n` +
            `Commit: ${title}\n` +
            `Repo: ${repo}\n` +
            `Görüntülemek için: ${ctx.publicUrl}/${repo}/ci/runs/${number}\n\n` +
            'Bu e-postaları Ayarlar → Bildirimler sayfasından kapatabilirsiniz.' +
            SIGNATURE,
        };
      }
      const issue = String(payload.type).startsWith('issue.');
      if (en) {
        return {
          subject: headerSafe(`[${repo}] #${number} ${title}`),
          text:
            `Hello ${lineSafe(payload.username)},\n\n` +
            `${lineSafe(payload.actor)} ${verb}\n\n` +
            `${issue ? 'Issue' : 'Pull request'}: #${number} ${title}\n` +
            `Repository: ${repo}\n` +
            `View: ${ctx.publicUrl}/${repo}/${issue ? 'issues' : 'pull'}/${number}\n\n` +
            'You can turn these e-mails off under Settings → Notifications.' +
            SIGNATURE_EN,
        };
      }
      return {
        subject: headerSafe(`[${repo}] #${number} ${title}`),
        text:
          `Merhaba ${lineSafe(payload.username)},\n\n` +
          `${lineSafe(payload.actor)} ${verb}\n\n` +
          `${issue ? 'Issue' : 'Pull request'}: #${number} ${title}\n` +
          `Repo: ${repo}\n` +
          `Görüntülemek için: ${ctx.publicUrl}/${repo}/${issue ? 'issues' : 'pull'}/${number}\n\n` +
          'Bu e-postaları Ayarlar → Bildirimler sayfasından kapatabilirsiniz.' +
          SIGNATURE,
      };
    }
    case 'system_alert': {
      // ADR-056 §7: kind, severity and numbers only; the text is ours.
      const kind = AlertKindSchema.parse(payload.kind);
      const severity = AlertSeveritySchema.parse(payload.severity);
      const details = AlertDetailsSchema.parse(payload.details ?? {});
      const event = String(payload.event);
      const title = alertTitle(kind, en ? 'en' : 'tr');
      const level = severity === 'critical' ? 'kritik' : 'uyarı';
      const opened = new Date(String(payload.openedAt));
      if (Number.isNaN(opened.getTime())) throw new Error('bad system_alert openedAt');
      const openedText = opened.toLocaleString('tr-TR', { timeZone: 'Europe/Istanbul', dateStyle: 'short', timeStyle: 'short' });
      if (en) {
        const levelEn = severity === 'critical' ? 'critical' : 'warning';
        const linesEn: Record<string, { subject: string; lead: string }> = {
          opened: { subject: `[Tayyar] Alert (${levelEn}): ${title}`, lead: `An alert was opened on Tayyar (${levelEn}).` },
          escalated: { subject: `[Tayyar] Alert critical: ${title}`, lead: 'An open alert became critical.' },
          reminder: { subject: `[Tayyar] Alert still open: ${title}`, lead: `This alert is still open (${levelEn}).` },
          resolved: { subject: `[Tayyar] Alert closed: ${title}`, lead: 'This alert closed; the condition is gone.' },
        };
        const lineEn = linesEn[event];
        if (!lineEn) throw new Error('bad system_alert event');
        const openedEn = opened.toLocaleString('en-GB', { timeZone: 'Europe/Istanbul', dateStyle: 'short', timeStyle: 'short' });
        return {
          subject: lineEn.subject,
          text:
            `Hello ${lineSafe(payload.username)},\n\n` +
            `${lineEn.lead}\n\n` +
            `${title}: ${event === 'resolved' ? 'resolved.' : alertDescription(kind, severity, details, 'en')}\n` +
            `Opened: ${openedEn}\n\n` +
            `Administration: ${ctx.publicUrl}/admin` +
            SIGNATURE_EN,
        };
      }
      const lines: Record<string, { subject: string; lead: string }> = {
        opened: { subject: `[Tayyar] Alarm (${level}): ${title}`, lead: `Tayyar'da bir alarm açıldı (${level}).` },
        escalated: { subject: `[Tayyar] Alarm kritik: ${title}`, lead: 'Açık bir alarm kritik seviyeye çıktı.' },
        reminder: { subject: `[Tayyar] Alarm sürüyor: ${title}`, lead: `Bu alarm hâlâ açık (${level}).` },
        resolved: { subject: `[Tayyar] Alarm kapandı: ${title}`, lead: 'Bu alarm kapandı; koşul artık yok.' },
      };
      const line = lines[event];
      if (!line) throw new Error('bad system_alert event');
      return {
        subject: line.subject,
        text:
          `Merhaba ${lineSafe(payload.username)},\n\n` +
          `${line.lead}\n\n` +
          `${title}: ${event === 'resolved' ? 'sorun giderildi.' : alertDescription(kind, severity, details)}\n` +
          `Açıldığı zaman: ${openedText}\n\n` +
          `Yönetim paneli: ${ctx.publicUrl}/admin` +
          SIGNATURE,
      };
    }
    case 'admin_test':
      if (en) {
        return {
          subject: 'Tayyar test e-mail',
          text: `Hello ${lineSafe(payload.username)},\n\n` + 'This e-mail was sent from the administration panel as a test. If you received it, the e-mail settings of Tayyar work.' + SIGNATURE_EN,
        };
      }
      return {
        subject: 'Tayyar test e-postası',
        text:
          `Merhaba ${lineSafe(payload.username)},\n\n` +
          'Bu e-posta yönetim panelinden test için gönderildi. Aldıysanız Tayyar e-posta ayarları çalışıyor.' +
          SIGNATURE,
      };
  }
}

/** Waits before attempts 2–5 (ADR-048 §3); after the 5th failure the row is FAILED. */
export const RETRY_DELAYS_MINUTES = [1, 5, 15, 30] as const;
export const MAX_ATTEMPTS = RETRY_DELAYS_MINUTES.length + 1;

/** When to try again after `attempts` failed attempts; null = give up. */
export function nextAttemptAt(attempts: number, now: Date): Date | null {
  const minutes = RETRY_DELAYS_MINUTES[attempts - 1];
  return attempts < MAX_ATTEMPTS && minutes !== undefined ? new Date(now.getTime() + minutes * 60_000) : null;
}
