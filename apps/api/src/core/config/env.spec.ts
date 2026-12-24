import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { EnvValidationError, loadConfig } from './env.js';

const SECRET_URL = 'postgresql://tayyar_app:s3cr3t-value@localhost:5440/tayyar';
const KEY = Buffer.alloc(32, 7).toString('base64');
const STORAGE = '/srv/git';
const BASE = { DATABASE_URL: SECRET_URL, MFA_ENCRYPTION_KEY: KEY, GIT_STORAGE_ROOT: STORAGE };

function expectInvalid(env: Record<string, string | undefined>): EnvValidationError {
  try {
    loadConfig(env);
  } catch (error) {
    expect(error).toBeInstanceOf(EnvValidationError);
    return error as EnvValidationError;
  }
  throw new Error('expected loadConfig to throw');
}

describe('loadConfig', () => {
  let dir: string;
  beforeAll(() => {
    dir = mkdtempSync(join(tmpdir(), 'tayyar-env-'));
  });
  afterAll(() => {
    rmSync(dir, { recursive: true, force: true });
  });

  it('the installation language is English unless TAYYAR_DEFAULT_LOCALE says otherwise (ADR-085)', () => {
    expect(loadConfig(BASE).TAYYAR_DEFAULT_LOCALE).toBe('en');
    expect(loadConfig({ ...BASE, TAYYAR_DEFAULT_LOCALE: 'tr' }).TAYYAR_DEFAULT_LOCALE).toBe('tr');
    expect(() => loadConfig({ ...BASE, TAYYAR_DEFAULT_LOCALE: 'de' })).toThrow();
  });

  it('applies defaults when only the required secrets are set', () => {
    const config = loadConfig(BASE);
    expect(config).toEqual({
      NODE_ENV: 'development',
      DATABASE_URL: SECRET_URL,
      API_HOST: '127.0.0.1',
      API_PORT: 3001,
      API_INTERNAL_HOST: '127.0.0.1',
      API_INTERNAL_PORT: 3101,
      APP_ORIGINS: ['http://127.0.0.1:3000', 'http://localhost:3000'],
      TRUSTED_PROXIES: ['loopback'],
      MFA_ENCRYPTION_KEY: Buffer.alloc(32, 7),
      MFA_ENCRYPTION_KEY_ID: 'k1',
      MFA_ENABLED: false,
      MFA_ENFORCE: true,
      ALERT_BACKUP_MAX_AGE_HOURS: 26,
      PAGES_SCHEME: 'https',
      PAGES_MAX_SITE_BYTES: 200 * 1024 * 1024,
      PAGES_MAX_FILES: 20_000,
      WEB_COMMIT_MAX_FILE_BYTES: 10 * 1024 * 1024,
      WEB_COMMIT_MAX_BYTES: 25 * 1024 * 1024,
      WEB_COMMIT_MAX_FILES: 100,
      CODE_SEARCH_ENABLED: true,
      CODE_SEARCH_MAX_FILE_BYTES: 512 * 1024,
      CODE_SEARCH_MAX_REPO_BYTES: 256 * 1024 * 1024,
      CODE_SEARCH_MAX_REPO_FILES: 100_000,
      CODE_SEARCH_TIMEOUT_MS: 5_000,
      DEPENDENCY_SCAN_ENABLED: true,
      ADVISORY_SYNC_ENABLED: false,
      ADVISORY_SOURCE_URL: 'https://osv-vulnerabilities.storage.googleapis.com',
      TAYYAR_DEFAULT_LOCALE: 'en',
      REPO_MAINTENANCE_HOUR_UTC: 0,
      SCHEDULER_ENABLED: true,
      GIT_STORAGE_ROOT: STORAGE,
      GIT_BINARY: '/usr/bin/git',
      GIT_READ_TIMEOUT_MS: 30_000,
      GIT_READ_CONCURRENCY: 8,
      GIT_VIEW_MAX_BYTES: 1024 * 1024,
      GIT_RAW_MAX_BYTES: 20 * 1024 * 1024,
      GIT_COMMITTER_NAME: 'Tayyar',
      GIT_COMMITTER_EMAIL: 'noreply@tayyar.invalid',
      GIT_TRANSPORT_CONCURRENCY: 8,
      GIT_TRANSPORT_IDLE_TIMEOUT_MS: 600_000,
      GIT_PUSH_MAX_BYTES: 2 * 1024 ** 3,
      GIT_MIN_FREE_BYTES: 1024 ** 3,
      GIT_ARCHIVE_TIMEOUT_MS: 120_000,
      GIT_ARCHIVE_MAX_BYTES: 512 * 1024 * 1024,
      GIT_ARCHIVE_CONCURRENCY: 2,
      SMTP_SECURITY: 'starttls',
    });
    expect(Object.isFrozen(config)).toBe(true);
  });

  describe('Pages (ADR-066 §2)', () => {
    it('is off by default and normalises the domain', () => {
      expect(loadConfig(BASE).PAGES_DOMAIN).toBeUndefined();
      const c = loadConfig({ ...BASE, PAGES_DOMAIN: ' Pages.Git.Example ', PAGES_SCHEME: 'http', PAGES_PORT: '8080' });
      expect([c.PAGES_DOMAIN, c.PAGES_SCHEME, c.PAGES_PORT, c.PAGES_MAX_SITE_BYTES]).toEqual(['pages.git.example', 'http', '8080', 200 * 1024 * 1024]);
    });

    it.each(['localhost', 'a..b', '-a.b', 'a.b/c', 'https://a.b'])('refuses the domain %j', (domain) => {
      expect(expectInvalid({ ...BASE, PAGES_DOMAIN: domain }).problems.join()).toMatch(/PAGES_DOMAIN/);
    });

    it('refuses a domain that holds an app origin', () => {
      const e = expectInvalid({ ...BASE, APP_ORIGINS: 'https://git.sirket.local', PAGES_DOMAIN: 'sirket.local' });
      expect(e.problems).toContain('PAGES_DOMAIN: an APP_ORIGINS host lies under it; sites must not share the app origin');
      expect(loadConfig({ ...BASE, APP_ORIGINS: 'https://git.sirket.local', PAGES_DOMAIN: 'pages.git.sirket.local' }).PAGES_DOMAIN).toBe('pages.git.sirket.local');
    });

    it('requires https in production', () => {
      const e = expectInvalid({ ...BASE, NODE_ENV: 'production', PAGES_DOMAIN: 'pages.example.com', PAGES_SCHEME: 'http' });
      expect(e.problems.join()).toMatch(/PAGES_SCHEME/);
      expect(loadConfig({ ...BASE, NODE_ENV: 'production', PAGES_DOMAIN: 'pages.localhost', PAGES_SCHEME: 'http' }).PAGES_SCHEME).toBe('http');
    });
  });

  describe('e-mail settings (ADR-048 §1)', () => {
    const MAIL = { ...BASE, SMTP_HOST: 'smtp.example.com', MAIL_FROM: 'git@example.com' };

    it('off without SMTP_HOST; mail-only settings without it are a mistake', () => {
      expect(loadConfig(BASE).SMTP_HOST).toBeUndefined();
      expect(expectInvalid({ ...BASE, MAIL_FROM: 'git@example.com', SMTP_PORT: '25' }).problems).toEqual([
        'SMTP_PORT: set SMTP_HOST too, or remove it',
        'MAIL_FROM: set SMTP_HOST too, or remove it',
      ]);
    });

    it('needs MAIL_FROM; user and password come together', () => {
      expect(expectInvalid({ ...BASE, SMTP_HOST: 'smtp.example.com' }).problems).toEqual(['MAIL_FROM: is required when SMTP_HOST is set']);
      expect(expectInvalid({ ...MAIL, SMTP_USER: 'git' }).problems).toEqual(['SMTP_USER: SMTP_USER and SMTP_PASSWORD_FILE go together']);
      expect(loadConfig(MAIL)).toMatchObject({ SMTP_HOST: 'smtp.example.com', SMTP_SECURITY: 'starttls', MAIL_FROM: 'git@example.com' });
    });

    it('the password only from a file, never echoed', () => {
      const file = join(dir, 'smtp-pass');
      writeFileSync(file, 'smtp-s3cret\n');
      expect(loadConfig({ ...MAIL, SMTP_USER: 'git', SMTP_PASSWORD_FILE: file }).SMTP_PASSWORD).toBe('smtp-s3cret');
      const error = expectInvalid({ ...MAIL, SMTP_USER: 'git', SMTP_PASSWORD: 'smtp-s3cret' });
      expect(error.problems).toContain('SMTP_PASSWORD: not allowed, use SMTP_PASSWORD_FILE');
      expect(error.message).not.toContain('smtp-s3cret');
    });

    it('no TLS only to localhost in production, and never with a password to another host', () => {
      expect(expectInvalid({ ...MAIL, NODE_ENV: 'production', SMTP_SECURITY: 'none' }).problems).toEqual([
        'SMTP_SECURITY: none is only allowed to localhost or outside production',
      ]);
      expect(loadConfig({ ...MAIL, NODE_ENV: 'production', SMTP_SECURITY: 'none', SMTP_HOST: '127.0.0.1' }).SMTP_SECURITY).toBe('none');
      const file = join(dir, 'smtp-pass2');
      writeFileSync(file, 'x');
      expect(expectInvalid({ ...MAIL, SMTP_SECURITY: 'none', SMTP_USER: 'git', SMTP_PASSWORD_FILE: file }).problems).toEqual([
        'SMTP_SECURITY: a password is never sent without TLS',
      ]);
    });

    it('rejects host names with anything but host characters', () => {
      expect(expectInvalid({ ...MAIL, SMTP_HOST: 'smtp.example.com\r\nRCPT' }).problems).toEqual(['SMTP_HOST: must be a host name or IPv4 address']);
    });
  });

  it('MFA_ENABLED: off by default, also in production; true turns it back on (ADR-061)', () => {
    expect(loadConfig({ ...BASE }).MFA_ENABLED).toBe(false);
    expect(loadConfig({ ...BASE, NODE_ENV: 'production' }).MFA_ENABLED).toBe(false);
    expect(loadConfig({ ...BASE, MFA_ENABLED: 'true' }).MFA_ENABLED).toBe(true);
    expect(expectInvalid({ ...BASE, MFA_ENABLED: 'yes' }).problems[0]).toMatch(/^MFA_ENABLED: /);
  });

  it('MFA_ENFORCE: on by default, false only outside production (ADR-052)', () => {
    expect(loadConfig({ ...BASE, MFA_ENFORCE: 'false' }).MFA_ENFORCE).toBe(false);
    expect(loadConfig({ ...BASE, NODE_ENV: 'test', MFA_ENFORCE: 'false' }).MFA_ENFORCE).toBe(false);
    expect(loadConfig({ ...BASE, NODE_ENV: 'production' }).MFA_ENFORCE).toBe(true);
    expect(expectInvalid({ ...BASE, NODE_ENV: 'production', MFA_ENFORCE: 'false' }).problems).toEqual(['MFA_ENFORCE: cannot be false in production (ADR-052)']);
    expect(expectInvalid({ ...BASE, MFA_ENFORCE: 'no' }).problems[0]).toMatch(/^MFA_ENFORCE: /);
  });

  it('reports missing required variables by name', () => {
    const error = expectInvalid({});
    expect(error.problems).toEqual(['DATABASE_URL: is required', 'MFA_ENCRYPTION_KEY: is required', 'GIT_STORAGE_ROOT: is required']);
  });

  it('treats an empty value as missing', () => {
    expect(expectInvalid({ ...BASE, DATABASE_URL: '' }).problems).toEqual(['DATABASE_URL: is required']);
    expect(loadConfig({ ...BASE, API_PORT: '' }).API_PORT).toBe(3001);
  });

  it('parses comma separated origins and proxies', () => {
    const config = loadConfig({
      ...BASE,
      APP_ORIGINS: 'https://git.example.com, http://127.0.0.1:8080',
      TRUSTED_PROXIES: 'loopback,uniquelocal,10.0.0.0/8',
      SCHEDULER_ENABLED: 'false',
    });
    expect(config.APP_ORIGINS).toEqual(['https://git.example.com', 'http://127.0.0.1:8080']);
    expect(config.TRUSTED_PROXIES).toEqual(['loopback', 'uniquelocal', '10.0.0.0/8']);
    expect(config.SCHEDULER_ENABLED).toBe(false);
  });

  it('rejects origins with a path, unknown proxy names and bad booleans', () => {
    const error = expectInvalid({
      ...BASE,
      APP_ORIGINS: 'https://git.example.com/app',
      TRUSTED_PROXIES: 'everyone',
      SCHEDULER_ENABLED: 'yes',
    });
    expect(error.problems).toEqual([
      expect.stringMatching(/^APP_ORIGINS: must be origins/),
      expect.stringMatching(/^TRUSTED_PROXIES: must be loopback/),
      expect.stringMatching(/^SCHEDULER_ENABLED: must be one of/),
    ]);
  });

  it('takes an http(s) advisory source only and drops the trailing slash (ADR-074 §2)', () => {
    expect(loadConfig({ ...BASE, ADVISORY_SOURCE_URL: 'https://osv.mirror.example/osv/' }).ADVISORY_SOURCE_URL).toBe('https://osv.mirror.example/osv');
    expect(expectInvalid({ ...BASE, ADVISORY_SOURCE_URL: 'file:///etc' }).problems).toEqual([expect.stringMatching(/^ADVISORY_SOURCE_URL:/)]);
  });

  it('requires a 32-byte MFA key and never echoes it', () => {
    const short = Buffer.from('s3cr3t-value-too-short').toString('base64');
    const error = expectInvalid({ ...BASE, MFA_ENCRYPTION_KEY: short });
    expect(error.problems).toEqual(['MFA_ENCRYPTION_KEY: must decode to exactly 32 bytes']);
    expect(error.message).not.toContain(short);
    expect(expectInvalid({ ...BASE, MFA_ENCRYPTION_KEY: 'not base64!' }).problems).toEqual([
      'MFA_ENCRYPTION_KEY: must be base64',
    ]);
  });

  it('takes a previous MFA key for rotation only together with its id, and an empty key file as none', () => {
    const old = Buffer.alloc(32, 9).toString('base64');
    const c = loadConfig({ ...BASE, MFA_PREVIOUS_ENCRYPTION_KEY: old, MFA_PREVIOUS_ENCRYPTION_KEY_ID: 'k0' });
    expect(c.MFA_PREVIOUS_ENCRYPTION_KEY).toEqual(Buffer.alloc(32, 9));
    expect(c.MFA_PREVIOUS_ENCRYPTION_KEY_ID).toBe('k0');
    expect(expectInvalid({ ...BASE, MFA_PREVIOUS_ENCRYPTION_KEY: old }).problems).toEqual([
      'MFA_PREVIOUS_ENCRYPTION_KEY: MFA_PREVIOUS_ENCRYPTION_KEY and MFA_PREVIOUS_ENCRYPTION_KEY_ID go together',
    ]);
    const same = expectInvalid({ ...BASE, MFA_PREVIOUS_ENCRYPTION_KEY: old, MFA_PREVIOUS_ENCRYPTION_KEY_ID: 'k1' });
    expect(same.problems).toEqual(['MFA_PREVIOUS_ENCRYPTION_KEY_ID: must differ from MFA_ENCRYPTION_KEY_ID']);
    expect(same.message).not.toContain(old);
    const empty = join(dir, 'mfa-previous-empty');
    writeFileSync(empty, '');
    expect(loadConfig({ ...BASE, MFA_PREVIOUS_ENCRYPTION_KEY_FILE: empty }).MFA_PREVIOUS_ENCRYPTION_KEY).toBeUndefined();
  });

  it('lists every problem at once and never echoes values', () => {
    const error = expectInvalid({
      MFA_ENCRYPTION_KEY: KEY,
      GIT_STORAGE_ROOT: STORAGE,
      DATABASE_URL: 'mysql://root:s3cr3t-value@db/x',
      API_PORT: '70000',
      NODE_ENV: 'staging-s3cr3t-value',
    });
    expect(error.problems).toHaveLength(3);
    expect(error.message).toContain('DATABASE_URL');
    expect(error.message).toContain('API_PORT');
    expect(error.message).toContain('NODE_ENV');
    expect(error.message).not.toContain('s3cr3t-value');
  });

  it('requires absolute Git paths and a clean committer identity', () => {
    const error = expectInvalid({
      ...BASE,
      GIT_STORAGE_ROOT: 'data/git',
      GIT_BINARY: '/usr/../tmp/git',
      GIT_COMMITTER_NAME: 'Evil <x@y>',
      GIT_COMMITTER_EMAIL: 'nope',
      GIT_READ_CONCURRENCY: '0',
    });
    expect(error.problems).toEqual([
      'GIT_STORAGE_ROOT: must be an absolute path without ".."',
      'GIT_BINARY: must be an absolute path without ".."',
      'GIT_READ_CONCURRENCY: is out of range',
      'GIT_COMMITTER_NAME: must not contain <, > or line breaks',
      'GIT_COMMITTER_EMAIL: must be an e-mail address',
    ]);
  });

  it('reads a secret from <NAME>_FILE and trims the trailing newline', () => {
    const file = join(dir, 'database_url');
    writeFileSync(file, `${SECRET_URL}\n`);
    expect(loadConfig({ MFA_ENCRYPTION_KEY: KEY, GIT_STORAGE_ROOT: STORAGE, DATABASE_URL_FILE: file }).DATABASE_URL).toBe(SECRET_URL);
    const keyFile = join(dir, 'mfa_key');
    writeFileSync(keyFile, `${KEY}\n`);
    expect(loadConfig({ DATABASE_URL: SECRET_URL, GIT_STORAGE_ROOT: STORAGE, MFA_ENCRYPTION_KEY_FILE: keyFile }).MFA_ENCRYPTION_KEY).toEqual(Buffer.alloc(32, 7));
  });

  it('rejects setting both <NAME> and <NAME>_FILE', () => {
    const file = join(dir, 'both');
    writeFileSync(file, SECRET_URL);
    const error = expectInvalid({ ...BASE, DATABASE_URL_FILE: file });
    expect(error.problems[0]).toMatch(/not both/);
    expect(error.message).not.toContain('s3cr3t-value');
  });

  it('reports an unreadable <NAME>_FILE without the path content', () => {
    const error = expectInvalid({ MFA_ENCRYPTION_KEY: KEY, GIT_STORAGE_ROOT: STORAGE, DATABASE_URL_FILE: join(dir, 'missing') });
    expect(error.problems).toContain('DATABASE_URL_FILE: file cannot be read');
  });

  it('treats an empty SMTP password file as no login and any other empty secret file as an error', () => {
    const empty = join(dir, 'empty');
    writeFileSync(empty, '\n');
    expect(loadConfig({ ...BASE, SMTP_PASSWORD_FILE: empty }).SMTP_PASSWORD).toBeUndefined();
    const error = expectInvalid({ MFA_ENCRYPTION_KEY: KEY, GIT_STORAGE_ROOT: STORAGE, DATABASE_URL_FILE: empty });
    expect(error.problems).toContain('DATABASE_URL_FILE: file is empty');
  });

  it('validates the SSH URL and the internal SSH token without echoing them', () => {
    const config = loadConfig({ ...BASE, GIT_SSH_URL: 'ssh://git@git.example.com:2222', GIT_SSH_INTERNAL_TOKEN: 'x'.repeat(32) });
    expect(config.GIT_SSH_URL).toBe('ssh://git@git.example.com:2222');
    const error = expectInvalid({ ...BASE, GIT_SSH_URL: 'git@host:2222', GIT_SSH_INTERNAL_TOKEN: 'short-s3cr3t' });
    expect(error.problems).toEqual(['GIT_SSH_URL: must look like ssh://git@host:2222', 'GIT_SSH_INTERNAL_TOKEN: is out of range']);
    expect(error.message).not.toContain('short-s3cr3t');
  });
});
