import type { Locale } from '@tayyar/shared';
import { isWellFormedPat, isWellFormedDeployToken } from '../../core/crypto/pat-format.js';

/**
 * Secret rules for the push check (ADR-064 §2). Each rule finds a candidate
 * value in one added line; `accept` may still turn it down (placeholder, low
 * entropy, bad checksum). Every regex is bounded (no nested open-ended
 * repetition), so a hostile line cannot make matching slow; lines over
 * MAX_LINE are not scanned at all.
 *
 * Nothing here returns or stores the value itself beyond `mask()`.
 */
export interface SecretRule {
  id: string;
  /** Shown to the person who pushed (Turkish, ADR-064 §3). */
  label: string;
  /** Capture group 1 (or `group`) is the secret value. */
  pattern: RegExp;
  group?: number;
  accept?: (value: string, line: string, match: RegExpExecArray) => boolean;
  /** Only for files whose path passes this test. */
  path?: (path: string) => boolean;
}

export interface LineFinding {
  rule: string;
  label: string;
  preview: string;
}

/** Lines longer than this are skipped (minified code, data blobs). */
export const MAX_LINE = 4096;
/** Line marker for a known false positive (ADR-064 §4). */
export const ALLOW_MARKER = 'tayyar:allow-secret';

const PLACEHOLDER_WORDS = ['example', 'sample', 'placeholder', 'changeme', 'change_me', 'change-me', 'dummy', 'fake', 'your_', 'your-', 'yourkey', 'yourpass', 'redacted', 'todo', 'xxxx', '****', '....', '<', '>', '${', '{{', '%(', 'process.env', 'os.environ', 'getenv'];
const PLACEHOLDER_VALUES = new Set(['password', 'passwd', 'secret', 'admin', 'root', 'pass', 'test', 'null', 'none', 'undefined', 'empty', 'string', 'token', 'apikey', 'api_key', 'value', 'parola', 'sifre', 'şifre', 'gizli']);

/** True for values that are clearly not a real secret: `changeme`, `<token>`, `${DB_PASS}`, `xxxxxxxx` … */
export function isPlaceholder(value: string): boolean {
  const v = value.toLowerCase().replace(/^["'`]|["'`]$/g, '');
  if (v.length === 0 || PLACEHOLDER_VALUES.has(v)) return true;
  if (v.startsWith('$') || v.startsWith('%')) return true;
  if (/^(.)\1+$/.test(v)) return true;
  return PLACEHOLDER_WORDS.some((w) => v.includes(w));
}

/** Shannon entropy in bits per character. */
export function entropy(value: string): number {
  const counts = new Map<string, number>();
  for (const c of value) counts.set(c, (counts.get(c) ?? 0) + 1);
  let bits = 0;
  for (const n of counts.values()) {
    const p = n / value.length;
    bits -= p * Math.log2(p);
  }
  return bits;
}

/** First four characters and the length: enough to find it, useless to anyone else. */
export function mask(value: string): string {
  return `${value.slice(0, 4)}… (${value.length} karakter)`;
}

const notPlaceholder = (value: string) => !isPlaceholder(value);

/** A random-looking value: long, mixed, high entropy (generic and .env rules). */
function looksRandom(value: string): boolean {
  if (isPlaceholder(value) || value.length < 16 || /\s/.test(value)) return false;
  const classes = [/[a-z]/, /[A-Z]/, /[0-9]/, /[^A-Za-z0-9]/].filter((r) => r.test(value)).length;
  return classes >= 2 && /[0-9]/.test(value) && entropy(value) >= 3.5;
}

const LOCAL_HOST = /^(localhost|127\.0\.0\.1|0\.0\.0\.0|\[::1\]|host\.docker\.internal)$/i;
const ENV_FILE = /(^|\/)\.env(\.[A-Za-z0-9_-]+)*$/;
const ENV_TEMPLATE = /\.(example|sample|template|dist|defaults?|schema)$/i;
const SECRET_NAME = /(pass(word|wd)?|pwd|secret|token|api[_-]?key|apikey|access[_-]?key|private[_-]?key|credential|auth|dsn|database_url|db_url|connection_string)/i;

export const SECRET_RULES: SecretRule[] = [
  { id: 'private-key', label: 'Özel anahtar', pattern: /(-----BEGIN (?:[A-Z0-9]+ ){0,3}PRIVATE KEY(?: BLOCK)?-----)/ },
  { id: 'aws-access-key-id', label: 'AWS erişim anahtarı', pattern: /\b((?:AKIA|ASIA|ABIA|ACCA)[A-Z2-7]{16})\b/, accept: notPlaceholder },
  {
    id: 'aws-secret-access-key',
    label: 'AWS gizli anahtarı',
    pattern: /aws.{0,20}?(?:secret|private).{0,20}?['"\s:=]{1,5}([A-Za-z0-9/+]{40})(?![A-Za-z0-9/+=])/i,
    accept: (v) => !isPlaceholder(v) && entropy(v) >= 3.5,
  },
  { id: 'github-token', label: 'GitHub token', pattern: /\b((?:ghp|gho|ghu|ghs|ghr)_[A-Za-z0-9]{36}|github_pat_[A-Za-z0-9_]{82})\b/ },
  { id: 'gitlab-token', label: 'GitLab token', pattern: /\b(glpat-[A-Za-z0-9_-]{20})(?![A-Za-z0-9_-])/ },
  { id: 'slack-token', label: 'Slack token', pattern: /\b(xox[baprs]-[A-Za-z0-9-]{10,72})/, accept: notPlaceholder },
  { id: 'slack-webhook', label: 'Slack webhook adresi', pattern: /(https:\/\/hooks\.slack\.com\/services\/T[A-Z0-9]{6,12}\/B[A-Z0-9]{6,12}\/[A-Za-z0-9]{24})/ },
  { id: 'google-api-key', label: 'Google API anahtarı', pattern: /\b(AIza[0-9A-Za-z_-]{35})(?![0-9A-Za-z_-])/, accept: notPlaceholder },
  { id: 'stripe-live-key', label: 'Stripe canlı anahtarı', pattern: /\b((?:sk|rk)_live_[0-9A-Za-z]{24,99})\b/ },
  {
    id: 'openai-key',
    label: 'OpenAI API anahtarı',
    pattern: /\b(sk-(?:proj-|svcacct-|admin-)?[A-Za-z0-9_-]{20,200}T3BlbkFJ[A-Za-z0-9_-]{20,200}|sk-proj-[A-Za-z0-9_-]{80,300})(?![A-Za-z0-9_-])/,
  },
  { id: 'anthropic-key', label: 'Anthropic API anahtarı', pattern: /\b(sk-ant-(?:api|admin)\d{2}-[A-Za-z0-9_-]{80,200})(?![A-Za-z0-9_-])/ },
  { id: 'npm-token', label: 'npm token', pattern: /\b(npm_[A-Za-z0-9]{36})\b/ },
  { id: 'sendgrid-key', label: 'SendGrid API anahtarı', pattern: /\b(SG\.[A-Za-z0-9_-]{22}\.[A-Za-z0-9_-]{43})(?![A-Za-z0-9_-])/ },
  { id: 'twilio-key', label: 'Twilio API anahtarı', pattern: /\b(SK[0-9a-f]{32})\b/ },
  { id: 'tayyar-token', label: 'Tayyar erişim token’ı', pattern: /\b(tyrp_[0-9A-Za-z]{49})\b/, accept: (v) => isWellFormedPat(v) },
  { id: 'tayyar-deploy-token', label: 'Tayyar yayın anahtarı', pattern: /\b(tyrd_[0-9A-Za-z]{49})\b/, accept: (v) => isWellFormedDeployToken(v) },
  {
    id: 'connection-string-password',
    label: 'Parolalı bağlantı adresi',
    pattern: /\b(?:postgres(?:ql)?|mysql|mariadb|mongodb(?:\+srv)?|rediss?|amqps?|mssql|sqlserver|ftp|smtps?):\/\/([^\s:@/'"`]{1,128}):([^\s@/'"`]{1,256})@([^\s:/'"`?]{1,256})/i,
    group: 2,
    // Local development databases (`postgres:postgres@localhost`) are not company secrets.
    accept: (v, _line, m) => !isPlaceholder(v) && v !== m[1] && !LOCAL_HOST.test(m[3] ?? ''),
  },
  {
    id: 'generic-secret',
    label: 'Gizli değer (parola, anahtar veya token)',
    pattern:
      /[A-Za-z0-9_.-]{0,40}?(?:password|passwd|pwd|secret|api[_-]?key|apikey|access[_-]?key|auth[_-]?token|access[_-]?token|client[_-]?secret|private[_-]?key|parola|sifre)[A-Za-z0-9_.-]{0,20}["']?\s{0,5}(?::=|=>|[:=])\s{0,5}["'`]([^"'`\s]{16,200})["'`]/i,
    accept: looksRandom,
  },
  {
    id: 'env-file',
    label: '.env dosyasında gizli değer',
    path: (p) => ENV_FILE.test(p) && !ENV_TEMPLATE.test(p),
    pattern: /^\s*(?:export\s+)?([A-Za-z_][A-Za-z0-9_]{0,100})\s*=\s*["']?([^"'\s]{8,500})/,
    group: 2,
    accept: (v, line) => {
      const name = /^\s*(?:export\s+)?([A-Za-z_][A-Za-z0-9_]*)/.exec(line)?.[1] ?? '';
      return SECRET_NAME.test(name) && !isPlaceholder(v);
    },
  },
];

/**
 * English labels for the push message (ADR-084), by rule id. `label` above
 * stays the Turkish one: web edits and Pages pass it on as it is.
 */
export const SECRET_RULE_LABELS_EN: Record<string, string> = {
  'private-key': 'Private key',
  'aws-access-key-id': 'AWS access key',
  'aws-secret-access-key': 'AWS secret key',
  'github-token': 'GitHub token',
  'gitlab-token': 'GitLab token',
  'slack-token': 'Slack token',
  'slack-webhook': 'Slack webhook URL',
  'google-api-key': 'Google API key',
  'stripe-live-key': 'Stripe live key',
  'openai-key': 'OpenAI API key',
  'anthropic-key': 'Anthropic API key',
  'npm-token': 'npm token',
  'sendgrid-key': 'SendGrid API key',
  'twilio-key': 'Twilio API key',
  'tayyar-token': 'Tayyar access token',
  'tayyar-deploy-token': 'Tayyar deploy key',
  'connection-string-password': 'Connection URL with a password',
  'generic-secret': 'Secret value (password, key or token)',
  'env-file': 'Secret value in a .env file',
};

/** A finding's label and preview in the pusher's language; Turkish is what scanLine() produced. */
export function localizedFinding(finding: LineFinding, locale: Locale): { label: string; preview: string } {
  if (locale === 'tr') return { label: finding.label, preview: finding.preview };
  return {
    label: SECRET_RULE_LABELS_EN[finding.rule] ?? finding.rule,
    preview: finding.preview.replace(/ \((\d+) karakter\)$/, ' ($1 characters)'),
  };
}

const SKIPPED_FILES = /(^|\/)(package-lock\.json|npm-shrinkwrap\.json|pnpm-lock\.yaml|yarn\.lock|bun\.lockb?|composer\.lock|Gemfile\.lock|poetry\.lock|Cargo\.lock|go\.sum)$|\.min\.(js|css)$|\.map$|(^|\/)node_modules\//;

/** Lock files, minified and vendored files are not scanned (ADR-064 §2). */
export function skipFile(path: string): boolean {
  return SKIPPED_FILES.test(path);
}

/** At most one finding per rule per line; the first matching rule in the list wins ties for the same value. */
export function scanLine(path: string, text: string): LineFinding[] {
  if (text.length > MAX_LINE || text.includes(ALLOW_MARKER)) return [];
  const findings: LineFinding[] = [];
  const seen = new Set<string>();
  for (const rule of SECRET_RULES) {
    if (rule.path && !rule.path(path)) continue;
    const match = rule.pattern.exec(text);
    const value = match?.[rule.group ?? 1];
    if (!value || seen.has(value)) continue;
    if (rule.accept && !rule.accept(value, text, match)) continue;
    seen.add(value);
    findings.push({ rule: rule.id, label: rule.label, preview: mask(value) });
  }
  return findings;
}
