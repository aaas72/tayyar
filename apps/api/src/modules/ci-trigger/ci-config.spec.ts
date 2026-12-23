import { describe, expect, it } from 'vitest';
import { CI_SUGGESTED_CONFIG } from '@tayyar/shared';
import { parseCiConfig } from './ci-config.js';

const error = (text: string) => {
  const r = parseCiConfig(text);
  if (r.ok) throw new Error('expected an error');
  return r.error;
};

describe('parseCiConfig', () => {
  it('parses the suggested configuration', () => {
    const r = parseCiConfig(CI_SUGGESTED_CONFIG);
    expect(r.ok).toBe(true);
    if (!r.ok) return;
    expect(r.config.on).toEqual({ push: { branches: ['**'] }, pull_request: { branches: ['main'] } });
    expect(r.config.jobs[0]).toMatchObject({ name: 'build', image: 'node:22', timeoutMinutes: 20 });
    expect(r.config.jobs[0]!.steps.map((s) => s.run)).toEqual(['npm ci', 'npm run lint --if-present', 'npm run build --if-present', 'npm run test --if-present']);
  });

  it('reads "on" as a key, not as the YAML 1.1 boolean', () => {
    const r = parseCiConfig('on: pull_request\njobs:\n  a:\n    image: node:22\n    steps: [npm test]\n');
    expect(r.ok && r.config.on).toEqual({ pull_request: { branches: ['**'] } });
  });

  it('keeps the jobs in file order, also when names look like numbers', () => {
    const job = '    image: node:22\n    steps: [npm test]\n';
    const r = parseCiConfig(`jobs:\n  zeta:\n${job}  "2":\n${job}  10:\n${job}  alpha:\n${job}  "1":\n${job}`);
    expect(r.ok && r.config.jobs.map((j) => j.name)).toEqual(['zeta', '2', '10', 'alpha', '1']);
  });

  it('keeps multi-line scripts', () => {
    const r = parseCiConfig('jobs:\n  a:\n    image: node:22\n    steps:\n      - run: |\n          echo 1\n          echo 2\n');
    expect(r.ok && r.config.jobs[0]!.steps[0]!.run).toBe('echo 1\necho 2\n');
  });

  // The API returns a code and its values (ADR-084); the web words them (server.codes, tested there).
  it('points at the line of a GitHub Actions step and says what to do', () => {
    const text = 'jobs:\n  build:\n    image: node:22\n    steps:\n      - uses: actions/checkout@v4\n      - run: npm ci\n';
    expect(error(text)).toEqual({ code: 'ci_config_unknown_key', params: { line: 5, path: 'jobs.build.steps.0.uses', key: 'uses' } });
  });

  it('points at runs-on', () => {
    expect(error('jobs:\n  build:\n    runs-on: ubuntu-latest\n    image: node:22\n    steps: [x]\n')).toEqual({
      code: 'ci_config_unknown_key',
      params: { line: 3, path: 'jobs.build.runs-on', key: 'runs-on' },
    });
  });

  it('points at a bad value, with the schema\'s problem worded in both languages', () => {
    expect(error('jobs:\n  build:\n    image: node\n    steps: [x]\n')).toEqual({
      code: 'ci_config_invalid',
      params: { line: 3, path: 'jobs.build.image', message: 'İmaj etiketi gerekli (ör. node:22).', messageEn: expect.stringMatching(/tag/i) },
    });
  });

  it('reports a missing key at its parent', () => {
    expect(error('jobs:\n  build:\n    image: node:22\n')).toEqual({ code: 'ci_config_required', params: { line: 2, path: 'jobs.build.steps', field: 'steps' } });
    expect(error('on: push\n')).toEqual({ code: 'ci_config_required', params: { line: 1, path: 'jobs', field: 'jobs' } });
  });

  it('words zod\'s own messages in Turkish and in English', () => {
    const e = error('- a\n');
    expect(e).toMatchObject({ code: 'ci_config_invalid', params: { line: 1, message: expect.stringMatching(/^Geçersiz değer/) } });
    expect(e.params?.messageEn).toMatch(/^Invalid/);
    expect(String(e.params?.messageEn)).not.toMatch(/[çğıöşüÇĞİÖŞÜ]/);
  });

  it.each([
    ['a syntax error', 'jobs:\n  build:\n    image: "node:22\n', { code: 'ci_config_yaml' }],
    ['a duplicate key', 'jobs:\n  a:\n    image: node:22\n    image: node:20\n    steps: [x]\n', { code: 'ci_config_yaml', params: { line: 4, detail: 'DUPLICATE_KEY' } }],
    ['a custom tag', 'jobs: !!js/function "x"\n', { code: expect.stringMatching(/^ci_config_/) }],
    ['an empty file', '', { code: 'ci_config_empty' }],
    ['a comment only', '# nothing\n', { code: 'ci_config_empty' }],
  ])('rejects %s', (_, text, expected) => {
    expect(error(text)).toMatchObject(expected);
  });

  it('refuses aliases (no expansion bombs)', () => {
    const bomb = 'a: &a [x, x, x, x, x, x, x, x, x]\nb: &b [*a, *a, *a, *a, *a, *a, *a, *a, *a]\nc: [*b, *b, *b, *b, *b, *b, *b, *b, *b]\njobs: {}\n';
    expect(error(bomb)).toEqual({ code: 'ci_config_aliases' });
  });

  it('refuses files over 64 KB and non-UTF-8 bytes', () => {
    expect(error('#'.repeat(64 * 1024 + 1))).toEqual({ code: 'ci_config_too_large', params: { kb: 64 } });
    const r = parseCiConfig(Buffer.from([0x6a, 0x6f, 0x62, 0x73, 0x3a, 0xff, 0x0a]));
    expect(r).toEqual({ ok: false, error: { code: 'ci_config_not_utf8' } });
  });
});

describe('YAML pitfalls', () => {
  it('a step that YAML reads as a boolean or number gets its own code', () => {
    expect(error('jobs:\n  build:\n    image: node:22\n    steps:\n      - run: true\n')).toEqual({
      code: 'ci_config_expected_text',
      params: { line: 5, path: 'jobs.build.steps.0.run', value: 'true', kind: 'boolean' },
    });
    expect(error('jobs:\n  build:\n    image: node:22\n    steps:\n      - name: 42\n        run: echo\n')).toEqual({
      code: 'ci_config_expected_text',
      params: { line: 5, path: 'jobs.build.steps.0.name', value: '42', kind: 'number' },
    });
  });
});

describe('texts CI writes itself (ADR-084)', () => {
  it('has the commit status descriptions and the step fallback in both languages', async () => {
    const { CI_TRIGGER_TEXTS, stepName } = await import('./ci-trigger.service.js');
    expect(Object.keys(CI_TRIGGER_TEXTS.en)).toEqual(Object.keys(CI_TRIGGER_TEXTS.tr));
    expect(CI_TRIGGER_TEXTS.tr.queued).toBe('Sırada');
    expect(Object.values(CI_TRIGGER_TEXTS.en).join(' ')).not.toMatch(/[çğıöşüÇĞİÖŞÜ]/);
    expect(stepName('  \n')).toBe('adım');
    expect(stepName('  \n', CI_TRIGGER_TEXTS.en.step)).toBe('step');
    expect(stepName('npm ci\nnpm test')).toBe('npm ci');
  });
});
