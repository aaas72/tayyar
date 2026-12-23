import { describe, expect, it } from 'vitest';
import { comparePep440, compareSemverText, cvss3BaseScore, fixedVersion, isAffected, normalizePackageName, severityOf, type AffectedPackage } from './advisory-version.js';

/** Every adjacent pair must be in ascending order, and each equal to itself. */
const ascending = (compare: (a: string, b: string) => number | null, list: string[]) => {
  for (let i = 0; i < list.length - 1; i++) {
    expect([list[i], list[i + 1], compare(list[i]!, list[i + 1]!)]).toEqual([list[i], list[i + 1], -1]);
    expect(compare(list[i + 1]!, list[i]!)).toBe(1);
    expect(compare(list[i]!, list[i]!)).toBe(0);
  }
};

describe('SemVer 2.0 (ADR-074 §3)', () => {
  it('orders pre-releases as the specification lists them', () => {
    ascending(compareSemverText, ['1.0.0-alpha', '1.0.0-alpha.1', '1.0.0-alpha.beta', '1.0.0-beta', '1.0.0-beta.2', '1.0.0-beta.11', '1.0.0-rc.1', '1.0.0', '1.0.1', '1.2.0', '1.10.0', '2.0.0', '10.0.0']);
  });

  it('ignores build metadata, compares numbers of any length, refuses what is not SemVer', () => {
    expect(compareSemverText('1.2.3+build.5', '1.2.3')).toBe(0);
    expect(compareSemverText('1.0.12345678901234567890', '1.0.12345678901234567889')).toBe(1);
    for (const bad of ['1.2', 'latest', '01.2.3', '1.2.3-', '^1.2.3', '']) expect(compareSemverText(bad, '1.0.0')).toBeNull();
  });
});

describe('PEP 440 (ADR-074 §3)', () => {
  it('orders the specification example list', () => {
    ascending(comparePep440, [
      '1.0.dev456',
      '1.0a1',
      '1.0a2.dev456',
      '1.0a12.dev456',
      '1.0a12',
      '1.0b1.dev456',
      '1.0b2',
      '1.0b2.post345.dev456',
      '1.0b2.post345',
      '1.0b2-346',
      '1.0c1.dev456',
      '1.0c1',
      '1.0rc2',
      '1.0c3',
      '1.0',
      '1.0+abc.5',
      '1.0+5',
      '1.0.post456.dev34',
      '1.0.post456',
      '1.1.dev1',
      '2.0',
      '1!0.1',
    ]);
  });

  it('normalizes spellings: trailing zeros, case, separators, v prefix', () => {
    for (const [a, b] of [
      ['1.0', '1.0.0'],
      ['1.0RC1', '1.0rc1'],
      ['1.0-alpha-1', '1.0a1'],
      ['v2.3', '2.3'],
      ['1.0.post', '1.0.post0'],
      ['1.0-1', '1.0.post1'],
    ])
      expect([a, b, comparePep440(a!, b!)]).toEqual([a, b, 0]);
    for (const bad of ['1.0~1', 'abc', '', '==1.0']) expect(comparePep440(bad, '1.0')).toBeNull();
  });

  it('normalizes PyPI names (PEP 503); npm names stay as they are', () => {
    expect(normalizePackageName('PyPI', 'Django_REST.framework')).toBe('django-rest-framework');
    expect(normalizePackageName('npm', '@Scope/Name')).toBe('@Scope/Name');
  });
});

describe('OSV ranges (ADR-074 §1)', () => {
  const range = (...events: AffectedPackage['ranges'][number]['events']): AffectedPackage => ({ ranges: [{ type: 'SEMVER', events }], versions: [] });

  it('introduced 0 to fixed: below the fix affected, from the fix on not', () => {
    const pkg = range({ introduced: '0' }, { fixed: '4.17.21' });
    expect(isAffected('npm', '4.17.20', pkg)).toBe(true);
    expect(isAffected('npm', '4.17.21-beta.1', pkg)).toBe(true);
    expect(isAffected('npm', '4.17.21', pkg)).toBe(false);
    expect(isAffected('npm', '5.0.0', pkg)).toBe(false);
    expect(fixedVersion('npm', '4.17.20', pkg)).toBe('4.17.21');
  });

  it('last_affected includes its version; nothing before introduced', () => {
    const pkg = range({ introduced: '1.0.0' }, { last_affected: '1.2.0' });
    expect(['0.9.0', '1.0.0', '1.2.0', '1.2.1'].map((v) => isAffected('npm', v, pkg))).toEqual([false, true, true, false]);
    expect(fixedVersion('npm', '1.1.0', pkg)).toBeNull();
  });

  it('several ranges and events in any order; the fix of the range that applies', () => {
    const pkg = range({ fixed: '2.0.3' }, { introduced: '2.0.0' }, { fixed: '1.0.1' }, { introduced: '0' });
    expect(['0.5.0', '1.0.1', '1.5.0', '2.0.1', '2.0.3'].map((v) => isAffected('npm', v, pkg))).toEqual([true, false, false, true, false]);
    expect(fixedVersion('npm', '0.5.0', pkg)).toBe('1.0.1');
    expect(fixedVersion('npm', '2.0.1', pkg)).toBe('2.0.3');
  });

  it('limit bounds a range; GIT ranges and versions that cannot be compared are ignored', () => {
    expect(isAffected('npm', '3.0.0', range({ introduced: '0' }, { limit: '2.0.0' }))).toBe(false);
    expect(isAffected('npm', '1.0.0', range({ introduced: '0' }, { limit: '2.0.0' }))).toBe(true);
    expect(isAffected('npm', '1.0.0', { ranges: [{ type: 'GIT', events: [{ introduced: '0' }] }], versions: [] })).toBe(false);
    expect(isAffected('npm', 'github:a/b', range({ introduced: '0' }))).toBe(false);
  });

  it('PyPI: ECOSYSTEM ranges with PEP 440 and the versions list, normalized', () => {
    const pkg: AffectedPackage = { ranges: [{ type: 'ECOSYSTEM', events: [{ introduced: '2.0' }, { fixed: '2.2.28' }] }], versions: ['1.11'] };
    expect(isAffected('PyPI', '2.2.27', pkg)).toBe(true);
    expect(isAffected('PyPI', '2.2.28', pkg)).toBe(false);
    expect(isAffected('PyPI', '2.2.28rc1', pkg)).toBe(true);
    expect(isAffected('PyPI', '1.11.0', pkg)).toBe(true);
    expect(isAffected('PyPI', '1.10', pkg)).toBe(false);
  });
});

describe('severity (ADR-074 §6)', () => {
  it('CVSS 3 base scores', () => {
    expect(cvss3BaseScore('CVSS:3.1/AV:N/AC:L/PR:N/UI:N/S:U/C:H/I:H/A:H')).toBe(9.8);
    expect(cvss3BaseScore('CVSS:3.1/AV:N/AC:L/PR:N/UI:R/S:C/C:L/I:L/A:N')).toBe(6.1);
    expect(cvss3BaseScore('CVSS:3.1/AV:L/AC:L/PR:L/UI:N/S:U/C:H/I:N/A:N')).toBe(5.5);
    expect(cvss3BaseScore('CVSS:3.0/AV:N/AC:H/PR:N/UI:N/S:U/C:N/I:N/A:H')).toBe(5.9);
    expect(cvss3BaseScore('CVSS:3.1/AV:N/AC:L/PR:N/UI:N/S:C/C:H/I:H/A:H')).toBe(10);
    expect(cvss3BaseScore('CVSS:3.1/AV:N/AC:L/PR:N/UI:N/S:U/C:N/I:N/A:N')).toBe(0);
    expect(cvss3BaseScore('CVSS:4.0/AV:N/AC:L/AT:N/PR:N/UI:N/VC:H/VI:H/VA:H/SC:N/SI:N/SA:N')).toBeNull();
    expect(cvss3BaseScore('CVSS:3.1/AV:X')).toBeNull();
  });

  it('GHSA rating first, then CVSS, then unknown; malicious packages are critical', () => {
    expect(severityOf({ id: 'GHSA-1', database_specific: { severity: 'MODERATE' }, severity: [{ type: 'CVSS_V3', score: 'CVSS:3.1/AV:N/AC:L/PR:N/UI:N/S:U/C:H/I:H/A:H' }] })).toBe('moderate');
    expect(severityOf({ id: 'PYSEC-1', severity: [{ type: 'CVSS_V3', score: 'CVSS:3.1/AV:N/AC:L/PR:N/UI:N/S:U/C:H/I:H/A:H' }] })).toBe('critical');
    expect(severityOf({ id: 'PYSEC-2', severity: [{ type: 'CVSS_V3', score: 'CVSS:3.1/AV:L/AC:L/PR:L/UI:N/S:U/C:H/I:N/A:N' }] })).toBe('moderate');
    expect(severityOf({ id: 'PYSEC-3' })).toBe('unknown');
    expect(severityOf({ id: 'MAL-2026-1' })).toBe('critical');
  });
});
