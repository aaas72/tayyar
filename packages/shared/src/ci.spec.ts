import { describe, expect, it } from 'vitest';
import {
  CI_JOBS_MAX,
  CI_SUGGESTED_CONFIG,
  CI_TIMEOUT_DEFAULT,
  CiConfigSchema,
  CiImagePatternSchema,
  CiImageSchema,
  ciTriggerMatches,
  matchesImagePattern,
  CiLogQuerySchema,
  CiRunListQuerySchema,
  CiSecretNameSchema,
  combineStatuses,
  CreateCiImageRequestSchema,
  PutCiSecretRequestSchema,
} from './ci.js';

const job = { image: 'node:22', steps: ['npm ci'] };
const parse = (v: unknown) => CiConfigSchema.safeParse(v);
const messages = (v: unknown) => {
  const r = parse(v);
  return r.success ? [] : r.error.issues.map((i) => `${i.path.join('.')}: ${i.message}`);
};

describe('CiConfigSchema', () => {
  it('normalises a minimal configuration', () => {
    const r = parse({ jobs: { build: job } });
    expect(r.success).toBe(true);
    expect(r.data).toEqual({
      on: { push: { branches: ['**'] } },
      jobs: [{ name: 'build', image: 'node:22', timeoutMinutes: CI_TIMEOUT_DEFAULT, env: {}, steps: [{ name: null, run: 'npm ci' }], pagesPath: null }],
    });
  });

  it.each([
    ['a word', 'push', { push: { branches: ['**'] } }],
    ['a list', ['push', 'pull_request'], { push: { branches: ['**'] }, pull_request: { branches: ['**'] } }],
    ['an object', { pull_request: { branches: ['main'] } }, { pull_request: { branches: ['main'] } }],
    ['an empty trigger', { push: null }, { push: { branches: ['**'] } }],
  ])('on: as %s', (_, on, expected) => {
    expect(parse({ on, jobs: { build: job } }).data?.on).toEqual(expected);
  });

  it('merges top-level env under job env and turns values into strings', () => {
    const r = parse({ env: { A: 1, B: 'x' }, jobs: { build: { ...job, env: { B: true } } } });
    expect(r.data?.jobs[0]?.env).toEqual({ A: '1', B: 'true' });
  });

  it('reads the Pages output folder of one job (ADR-066 §6)', () => {
    const r = parse({ jobs: { build: { ...job, pages: { path: './dist/' } }, lint: job } });
    expect(r.data?.jobs.map((j) => j.pagesPath)).toEqual(['dist', null]);
    expect(parse({ jobs: { build: { ...job, pages: { path: '/' } } } }).data?.jobs[0]?.pagesPath).toBe('');
  });

  it('keeps step names and the job timeout', () => {
    const r = parse({ jobs: { t: { image: 'python:3.13-slim', timeout: 5, steps: [{ name: 'Test', run: 'pytest' }] } } });
    expect(r.data?.jobs[0]).toMatchObject({ timeoutMinutes: 5, steps: [{ name: 'Test', run: 'pytest' }] });
  });

  it.each([
    ['GitHub Actions uses:', { jobs: { build: { image: 'node:22', steps: [{ uses: 'actions/checkout@v4' }] } } }],
    ['runs-on instead of image', { jobs: { build: { 'runs-on': 'ubuntu-latest', steps: ['x'] } } }],
    ['an unknown top-level key', { jobs: { build: job }, name: 'CI' }],
    ['an unknown trigger', { on: ['push', 'schedule'], jobs: { build: job } }],
    ['no trigger', { on: {}, jobs: { build: job } }],
    ['no jobs', { jobs: {} }],
    ['too many jobs', { jobs: Object.fromEntries(Array.from({ length: CI_JOBS_MAX + 1 }, (_, i) => [`j${i}`, job])) }],
    ['a bad job name', { jobs: { 'build job': job } }],
    ['no steps', { jobs: { build: { image: 'node:22', steps: [] } } }],
    ['an empty script', { jobs: { build: { image: 'node:22', steps: ['  '] } } }],
    ['a long script', { jobs: { build: { image: 'node:22', steps: ['x'.repeat(16 * 1024 + 1)] } } }],
    ['a timeout over the limit', { jobs: { build: { ...job, timeout: 61 } } }],
    ['an image without a tag', { jobs: { build: { image: 'node', steps: ['x'] } } }],
    ['a reserved env name', { jobs: { build: { ...job, env: { TAYYAR_SHA: 'x' } } } }],
    ['PATH', { env: { PATH: '/x' }, jobs: { build: job } }],
    ['a bad branch pattern', { on: { push: { branches: ['a..b'] } }, jobs: { build: job } }],
    ['a nested env value', { env: { A: { b: 1 } }, jobs: { build: job } }],
    ['two pages jobs', { jobs: { a: { ...job, pages: { path: 'dist' } }, b: { ...job, pages: { path: 'out' } } } }],
    ['a pages path outside the workspace', { jobs: { build: { ...job, pages: { path: '../x' } } } }],
    ['an unknown pages key', { jobs: { build: { ...job, pages: { path: 'dist', branch: 'main' } } } }],
  ])('rejects %s', (_, config) => {
    expect(messages(config).length).toBeGreaterThan(0);
  });

  it('says which key it did not expect', () => {
    expect(messages({ jobs: { build: { image: 'node:22', steps: [{ uses: 'x' }] } } }).join('\n')).toMatch(/jobs\.build\.steps\.0/);
  });

  it('accepts the suggested configuration (parsed by hand)', () => {
    expect(CI_SUGGESTED_CONFIG).toContain('image: node:22');
    const r = parse({
      on: { push: { branches: ['**'] }, pull_request: { branches: ['main'] } },
      jobs: { build: { image: 'node:22', timeout: 20, steps: [{ name: 'Bağımlılıkları kur', run: 'npm ci' }] } },
    });
    expect(r.success).toBe(true);
  });
});

describe('ciTriggerMatches', () => {
  const config = parse({ on: { push: { branches: ['main', 'feature/*'] }, pull_request: null }, jobs: { b: job } }).data!;
  it.each([
    ['push', 'main', true],
    ['push', 'feature/x', true],
    ['push', 'feature/x/y', false],
    ['push', 'dev', false],
    ['pull_request', 'anything', true],
  ] as const)('%s on %s → %s', (trigger, branch, expected) => {
    expect(ciTriggerMatches(config, trigger, branch)).toBe(expected);
  });
  it('a trigger that is not configured never matches', () => {
    const pushOnly = parse({ jobs: { b: job } }).data!;
    expect(ciTriggerMatches(pushOnly, 'pull_request', 'main')).toBe(false);
  });
});

describe('images', () => {
  it.each(['node:22', 'node:22-alpine', 'python:3.13-slim', 'library/node:22', 'registry.local:5000/team/node:22.11.0', 'mcr.microsoft.com/playwright:v1.50.0-noble'])(
    'accepts %s',
    (image) => expect(CiImageSchema.safeParse(image).success).toBe(true),
  );
  it.each(['node', 'node:', 'Node:22', '-node:22', 'node:22;rm', 'node :22', '../node:22', 'node@sha256:abc', 'a\nnode:22'])('rejects %j', (image) =>
    expect(CiImageSchema.safeParse(image).success).toBe(false),
  );
  it('trims surrounding whitespace', () => expect(CiImageSchema.parse(' node:22\n')).toBe('node:22'));

  it.each([
    ['node:22*', 'node:22', true],
    ['node:22*', 'node:22-alpine', true],
    ['node:22*', 'node:20', false],
    ['node:22*', 'evil/node:22', false],
    ['python:3.*-slim', 'python:3.13-slim', true],
    ['python:3.*-slim', 'python:3.13', false],
    ['node:22', 'node:22-alpine', false],
    ['node:*', 'node:22/../x', false],
  ] as const)('%s matches %s → %s', (pattern, image, expected) => {
    expect(matchesImagePattern(pattern, image)).toBe(expected);
  });

  it.each(['node:22*', 'node:*', 'registry.local/x/*:1'])('pattern %s is valid', (p) => expect(CiImagePatternSchema.safeParse(p).success).toBe(true));
  it.each(['node', '**', 'node:**', 'a b:1', ''])('pattern %j is invalid', (p) => expect(CiImagePatternSchema.safeParse(p).success).toBe(false));
});

describe('CI user API schemas', () => {
  it('combines statuses: failure or error > pending > success; none is null', () => {
    expect(combineStatuses([])).toBeNull();
    expect(combineStatuses(['success', 'success'])).toBe('success');
    expect(combineStatuses(['success', 'pending'])).toBe('pending');
    expect(combineStatuses(['pending', 'error'])).toBe('failure');
    expect(combineStatuses(['success', 'failure'])).toBe('failure');
  });

  it('secret names are upper case and not reserved; values are bounded', () => {
    for (const ok of ['API_KEY', '_X', 'DEPLOY_TOKEN_2', 'CIX']) expect(CiSecretNameSchema.safeParse(ok).success).toBe(true);
    for (const bad of ['api_key', '1KEY', 'A-B', 'TAYYAR_TOKEN', 'CI', 'PATH', 'HOME', 'A'.repeat(65), '']) expect(CiSecretNameSchema.safeParse(bad).success).toBe(false);
    expect(PutCiSecretRequestSchema.safeParse({ value: '' }).success).toBe(false);
    expect(PutCiSecretRequestSchema.safeParse({ value: 'ş'.repeat(16 * 1024) }).success).toBe(true);
    expect(PutCiSecretRequestSchema.safeParse({ value: 'ş'.repeat(16 * 1024 + 1) }).success).toBe(false);
    expect(PutCiSecretRequestSchema.safeParse({ value: 'x', extra: 1 }).success).toBe(false);
  });

  it('image requests take a valid pattern; run list queries are bounded', () => {
    expect(CreateCiImageRequestSchema.parse({ pattern: ' node:22* ' })).toEqual({ pattern: 'node:22*', note: '' });
    expect(CreateCiImageRequestSchema.safeParse({ pattern: 'node' }).success).toBe(false);
    expect(CiRunListQuerySchema.parse({ page: '2', state: 'failure' })).toEqual({ page: 2, state: 'failure' });
    expect(CiRunListQuerySchema.safeParse({ state: 'skipped' }).success).toBe(false);
    expect(CiLogQuerySchema.parse({})).toEqual({ after: -1 });
  });
});
