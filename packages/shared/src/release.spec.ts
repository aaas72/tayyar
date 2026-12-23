import { describe, expect, it } from 'vitest';
import {
  archiveBaseName,
  archiveUrl,
  ArchiveQuerySchema,
  compareSemver,
  CreateReleaseRequestSchema,
  CreateTagRequestSchema,
  isSemverTag,
  parseSemverTag,
  previousSemverTag,
  SEMVER_TAG_SOURCE,
  sortSemverTagsDesc,
  UpdateReleaseRequestSchema,
} from './release.js';

describe('SemVer tags (ADR-044 §4)', () => {
  it.each([
    'v0.0.0',
    'v1.2.3',
    'v10.20.30',
    'v1.0.0-alpha',
    'v1.0.0-alpha.1',
    'v1.0.0-0.3.7',
    'v1.0.0-x.7.z.92',
    'v1.0.0-x-y-z.--',
    'v1.0.0+20130313144700',
    'v1.0.0-beta+exp.sha.5114f85',
    'v1.0.0+21AF26D3----117B344092BD',
    'v99999999999999999999.0.0',
  ])('accepts %s', (tag) => {
    expect(isSemverTag(tag)).toBe(true);
  });

  it.each([
    '1.2.3',
    'V1.2.3',
    'v1.2',
    'v1.2.3.4',
    'v01.2.3',
    'v1.02.3',
    'v1.2.03',
    'v1.2.3-',
    'v1.2.3-01',
    'v1.2.3-alpha..1',
    'v1.2.3+',
    'v1.2.3+a+b',
    'v1.2.3 ',
    ' v1.2.3',
    'v1.2.3\n',
    'v-1.2.3',
    'vx.y.z',
    `v1.2.3-${'a'.repeat(260)}`,
  ])('rejects %j', (tag) => {
    expect(isSemverTag(tag)).toBe(false);
  });

  it('splits pre-release and build identifiers', () => {
    expect(parseSemverTag('v1.2.3-rc.1+build.7')).toEqual({ major: '1', minor: '2', patch: '3', prerelease: ['rc', '1'], build: ['build', '7'] });
    expect(parseSemverTag('v1.2.3')).toMatchObject({ prerelease: [], build: [] });
  });

  it('orders by SemVer precedence (spec §11 example chain)', () => {
    const chain = ['v1.0.0-alpha', 'v1.0.0-alpha.1', 'v1.0.0-alpha.beta', 'v1.0.0-beta', 'v1.0.0-beta.2', 'v1.0.0-beta.11', 'v1.0.0-rc.1', 'v1.0.0', 'v2.0.0', 'v2.1.0', 'v2.1.1', 'v10.0.0'];
    for (let i = 0; i + 1 < chain.length; i++) {
      const a = parseSemverTag(chain[i]!)!;
      const b = parseSemverTag(chain[i + 1]!)!;
      expect(compareSemver(a, b), `${chain[i]} < ${chain[i + 1]}`).toBe(-1);
      expect(compareSemver(b, a)).toBe(1);
    }
    expect(sortSemverTagsDesc([...chain].reverse().concat('not-semver'))).toEqual([...chain].reverse());
  });

  it('ignores build metadata and compares long numbers exactly', () => {
    expect(compareSemver(parseSemverTag('v1.0.0+a')!, parseSemverTag('v1.0.0+b')!)).toBe(0);
    expect(compareSemver(parseSemverTag('v9007199254740993.0.0')!, parseSemverTag('v9007199254740992.0.0')!)).toBe(1);
  });

  it('picks the previous tag, skipping pre-releases for a stable version', () => {
    const tags = ['v1.0.0', 'v1.1.0-rc.1', 'v1.1.0', 'v1.2.0-beta', 'v2.0.0', 'nightly'];
    expect(previousSemverTag('v1.2.0', tags)).toBe('v1.1.0');
    expect(previousSemverTag('v1.2.0-rc.1', tags)).toBe('v1.2.0-beta');
    expect(previousSemverTag('v1.1.0', tags)).toBe('v1.0.0');
    expect(previousSemverTag('v1.0.0', tags)).toBeNull();
    expect(previousSemverTag('v3.0.0', tags)).toBe('v2.0.0');
    expect(previousSemverTag('nightly', tags)).toBeNull();
  });

  it('is a valid PostgreSQL / JS expression source', () => {
    expect(new RegExp(SEMVER_TAG_SOURCE).test('v1.2.3-rc.1')).toBe(true);
  });
});

describe('request schemas', () => {
  it('release: version, title and defaults', () => {
    expect(CreateReleaseRequestSchema.parse({ tagName: 'v1.0.0', title: ' Birinci ' })).toEqual({ tagName: 'v1.0.0', title: 'Birinci', notes: '', prerelease: false, draft: false });
    expect(CreateReleaseRequestSchema.safeParse({ tagName: '1.0.0', title: 'x' }).success).toBe(false);
    expect(CreateReleaseRequestSchema.safeParse({ tagName: 'v1.0.0', title: '' }).success).toBe(false);
    expect(CreateReleaseRequestSchema.safeParse({ tagName: 'v1.0.0', title: 'x', target: 'HEAD~1' }).success).toBe(false);
    expect(CreateReleaseRequestSchema.safeParse({ tagName: 'v1.0.0', title: 'x', extra: 1 }).success).toBe(false);
    expect(UpdateReleaseRequestSchema.safeParse({}).success).toBe(false);
    expect(UpdateReleaseRequestSchema.safeParse({ notes: '' }).success).toBe(true);
  });

  it('tag: any valid ref name, not a revision expression', () => {
    expect(CreateTagRequestSchema.parse({ name: 'release/2026-12', target: 'main' })).toEqual({ name: 'release/2026-12', target: 'main', message: '' });
    for (const name of ['-x', 'a..b', 'a b', 'HEAD', 'x.lock', 'a^{}']) {
      expect(CreateTagRequestSchema.safeParse({ name, target: 'main' }).success, name).toBe(false);
    }
  });

  it('archive: format allowlist, ref rules, names', () => {
    expect(ArchiveQuerySchema.parse({ ref: 'main' })).toEqual({ ref: 'main', format: 'zip' });
    expect(ArchiveQuerySchema.safeParse({ ref: 'main', format: 'tar' }).success).toBe(false);
    expect(ArchiveQuerySchema.safeParse({ ref: '--output=/tmp/x' }).success).toBe(false);
    expect(archiveBaseName('demo', 'feature/x')).toBe('demo-feature-x');
    expect(archiveUrl('ali', 'demo', 'feature/x', 'tar.gz')).toBe('/api/v1/repos/ali/demo/download?ref=feature%2Fx&format=tar.gz');
  });
});
