import { createTransport } from 'nodemailer';
import type { AppConfig } from '../../core/config/env.js';

export interface OutgoingMail {
  to: string;
  subject: string;
  text: string;
}

/** What the sender needs from SMTP; tests may supply their own. */
export interface MailTransport {
  send(mail: OutgoingMail): Promise<void>;
}

export const MAIL_TRANSPORT = Symbol('MAIL_TRANSPORT');

const DEFAULT_PORT = { tls: 465, starttls: 587, none: 25 } as const;

/** Host and port shown in the admin panel; never the user or password. */
export function smtpSummary(config: AppConfig): { host: string; port: number; security: AppConfig['SMTP_SECURITY'] } | null {
  if (!config.SMTP_HOST) return null;
  return { host: config.SMTP_HOST, port: config.SMTP_PORT ?? DEFAULT_PORT[config.SMTP_SECURITY], security: config.SMTP_SECURITY };
}

/**
 * nodemailer over SMTP (ADR-048 §2). Certificates are always verified;
 * starttls refuses to continue without TLS; nothing is logged; the message
 * can never pull in files or URLs.
 */
export function smtpTransport(config: AppConfig): MailTransport | null {
  const smtp = smtpSummary(config);
  if (!smtp || !config.MAIL_FROM) return null;
  const transport = createTransport({
    host: smtp.host,
    port: smtp.port,
    secure: smtp.security === 'tls',
    requireTLS: smtp.security === 'starttls',
    ignoreTLS: smtp.security === 'none',
    auth: config.SMTP_USER && config.SMTP_PASSWORD ? { user: config.SMTP_USER, pass: config.SMTP_PASSWORD } : undefined,
    tls: { rejectUnauthorized: true, minVersion: 'TLSv1.2' },
    connectionTimeout: 15_000,
    greetingTimeout: 15_000,
    socketTimeout: 30_000,
    logger: false,
    debug: false,
    disableFileAccess: true,
    disableUrlAccess: true,
  });
  const from = { name: 'Tayyar', address: config.MAIL_FROM };
  return {
    async send(mail) {
      await transport.sendMail({ from, to: mail.to, subject: mail.subject, text: mail.text, textEncoding: 'quoted-printable' });
    },
  };
}
