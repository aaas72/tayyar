import { describe, expect, it } from 'vitest';
import { generatePat } from '../../core/crypto/pat-format.js';
import { addedLines, unquotePath } from './added-lines.js';
import { ALLOW_MARKER, isPlaceholder, mask, MAX_LINE, scanLine, skipFile } from './secret-rules.js';

/** Fake secrets are assembled at run time so that no scanner flags this file. */
const j = (...parts: string[]) => parts.join('');
const AWS_ID = j('AK', 'IA', 'QW3ERT7YUI2OP4AS');
const AWS_SECRET = j('wJalrXUtnFEMI', '/K7MDENG/bPxRfiCYzQ9a8b7c6d');
const GH = j('gh', 'p_', 'a1B2c3D4e5F6g7H8i9J0k1L2m3N4o5P6q7R8');
const GOOGLE = j('AI', 'za', 'Sy9aB8cD7eF6gH5iJ4kL3mN2oP1qR0sT9uV');
const STRIPE = j('sk_', 'live_', '4eC39HqLyjWDarjtT1zdp7dc');
const SLACK = j('xo', 'xb-', '123456789012-AbCdEfGhIjKl');
const KEY_HEADER = j('-----BEGIN ', 'RSA ', 'PRIVATE KEY-----');

const rules = (path: string, text: string) => scanLine(path, text).map((f) => f.rule);

describe('secret rules (ADR-064 §2)', () => {
  it.each([
    ['private-key', 'id_rsa', KEY_HEADER],
    ['aws-access-key-id', 'config.js', `const id = "${AWS_ID}";`],
    ['aws-secret-access-key', 'config.py', `aws_secret_access_key = "${AWS_SECRET}"`],
    ['github-token', 'deploy.sh', `TOKEN=${GH}`],
    ['google-api-key', 'maps.js', `key: '${GOOGLE}',`],
    ['stripe-live-key', 'pay.ts', `const stripe = new Stripe("${STRIPE}");`],
    ['slack-token', 'bot.js', `slack.token = "${SLACK}"`],
    ['connection-string-password', 'db.ts', `const url = "postgres://app:${j('S3cr3t', 'Pa55w0rd')}@db.internal:5432/app";`],
    ['generic-secret', 'api.ts', `const apiKey = "${j('aB3dE5gH7j', 'K9mN2pQ4sT')}";`],
    ['env-file', '.env', `DATABASE_PASSWORD=${j('Xk9#mP2', '$vL5q')}`],
    ['env-file', 'site/.env.production', `export STRIPE_SECRET="${j('Zq8', 'Lm3Wp9Rt')}"`],
  ])('%s is found in %s', (rule, path, text) => {
    expect(rules(path, text)).toContain(rule);
  });

  it('recognises a Tayyar token only with a valid checksum', () => {
    const pat = generatePat();
    expect(rules('ci.sh', `export TAYYAR_TOKEN=${pat}`)).toContain('tayyar-token');
    const broken = pat.slice(0, -1) + (pat.endsWith('A') ? 'B' : 'A');
    expect(rules('ci.sh', `export TAYYAR_TOKEN=${broken}`)).not.toContain('tayyar-token');
  });

  it.each([
    ['placeholder password in a connection string', 'db.ts', 'postgres://app:changeme@db.internal/app'],
    ['local development database', 'docker-compose.yml', 'DATABASE_URL: postgres://postgres:secretpw@localhost:5432/app'],
    ['user equals password', 'docker-compose.yml', 'postgres://tayyar:tayyar@db:5432/tayyar'],
    ['environment reference', 'db.ts', 'postgres://app:${DB_PASSWORD}@db/app'],
    ['value from the environment', 'api.ts', 'const apiKey = process.env.API_KEY;'],
    ['template value', 'api.ts', `const apiKey = "YOUR_API_KEY_HERE_123";`],
    ['no digits, words only', 'form.ts', `const passwordLabel = "Lütfen-parolanizi-girin";`],
    ['.env template', '.env.example', `DATABASE_PASSWORD=${j('Xk9#mP2', '$vL5q')}`],
    ['.env without secret names', '.env', 'PORT=3000000000'],
    ['.env placeholder', '.env', 'API_KEY=changeme-later'],
    ['AWS documentation key', 'README.md', j('AKIA', 'IOSFODNN7EXAMPLE')],
    ['ordinary code', 'app.ts', 'const total = items.reduce((sum, item) => sum + item.price, 0);'],
  ])('ignores %s', (_name, path, text) => {
    expect(scanLine(path, text)).toEqual([]);
  });

  it('skips a line with the allow marker and lines that are too long', () => {
    expect(scanLine('config.js', `const id = "${AWS_ID}"; // ${ALLOW_MARKER} test fixture`)).toEqual([]);
    expect(scanLine('bundle.js', `${'x'.repeat(MAX_LINE)}${AWS_ID}`)).toEqual([]);
  });

  it('never shows the value: four characters and the length', () => {
    const [finding] = scanLine('config.js', `const id = "${AWS_ID}";`);
    expect(finding!.preview).toBe(`${AWS_ID.slice(0, 4)}… (20 karakter)`);
    expect(JSON.stringify(finding)).not.toContain(AWS_ID);
    expect(mask('abcdefgh')).toBe('abcd… (8 karakter)');
  });

  it('reports one finding per value even when two rules match it', () => {
    const found = scanLine('config.py', `aws_secret_access_key = "${AWS_SECRET}"`);
    expect(found.filter((f) => f.preview.startsWith(AWS_SECRET.slice(0, 4)))).toHaveLength(1);
  });

  it('skips lock files, minified files, source maps and node_modules', () => {
    for (const p of ['package-lock.json', 'web/pnpm-lock.yaml', 'yarn.lock', 'dist/app.min.js', 'a.css.map', 'node_modules/x/index.js']) expect(skipFile(p), p).toBe(true);
    expect(skipFile('src/app.js')).toBe(false);
  });

  it('knows placeholders', () => {
    for (const v of ['changeme', '<token>', '${SECRET}', 'xxxxxxxx', 'your_api_key', 'password', '%(pw)s']) expect(isPlaceholder(v), v).toBe(true);
    expect(isPlaceholder('Xk9#mP2$vL5q')).toBe(false);
  });

  it('stays fast on hostile lines', () => {
    const hostile = ['password='.repeat(400), `${'a'.repeat(4000)}=`, `postgres://${'a:'.repeat(1000)}`, `"${'k'.repeat(3000)}"`];
    const started = performance.now();
    for (const line of hostile) scanLine('.env', line.slice(0, MAX_LINE));
    expect(performance.now() - started).toBeLessThan(200);
  });
});

describe('added lines of git log -p -U0', () => {
  const output = [
    '\0' + 'a'.repeat(40),
    '',
    'diff --git a/src/app.ts b/src/app.ts',
    'index 1111111..2222222 100644',
    '--- a/src/app.ts',
    '+++ b/src/app.ts',
    '@@ -3,0 +4,2 @@ export function x() {',
    '+const one = 1;',
    '++++ not a header',
    '@@ -10 +12 @@',
    '-old',
    '+new',
    'diff --git a/gone.txt b/gone.txt',
    'deleted file mode 100644',
    '--- a/gone.txt',
    '+++ /dev/null',
    '@@ -1 +0,0 @@',
    '-bye',
    '\0' + 'b'.repeat(40),
    '',
    'diff --git "a/\\303\\274.txt" "b/\\303\\274.txt"',
    'new file mode 100644',
    '--- /dev/null',
    '+++ "b/\\303\\274.txt"',
    '@@ -0,0 +1 @@',
    '+merhaba',
    'diff --git a/logo.png b/logo.png',
    'Binary files /dev/null and b/logo.png differ',
  ].join('\n');

  it('yields commit, path, new line number and text of each added line', () => {
    expect([...addedLines(output)]).toEqual([
      { commit: 'a'.repeat(40), path: 'src/app.ts', line: 4, text: 'const one = 1;' },
      { commit: 'a'.repeat(40), path: 'src/app.ts', line: 5, text: '+++ not a header' },
      { commit: 'a'.repeat(40), path: 'src/app.ts', line: 12, text: 'new' },
      { commit: 'b'.repeat(40), path: 'ü.txt', line: 1, text: 'merhaba' },
    ]);
  });

  it('unquotes git paths', () => {
    expect(unquotePath('"b/a\\tb\\"c\\303\\274"')).toBe('b/a\tb"cü');
    expect(unquotePath('b/plain.txt')).toBe('b/plain.txt');
  });
});
