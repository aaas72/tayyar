import { osvRows } from './advisory-importer.js';

const base = {
  id: 'GHSA-aaaa-bbbb-cccc',
  aliases: ['CVE-2020-8203'],
  summary: 'Prototype pollution in lodash',
  modified: '2024-01-01T00:00:00Z',
  published: '2020-07-15T00:00:00Z',
  database_specific: { severity: 'HIGH' },
  affected: [
    { package: { ecosystem: 'npm', name: 'lodash' }, ranges: [{ type: 'SEMVER', events: [{ introduced: '0' }, { fixed: '4.17.19' }] }] },
    { package: { ecosystem: 'PyPI', name: 'Not_Here' }, versions: ['1.0'] },
    { package: { ecosystem: 'npm', name: 'lodash-es' }, ranges: [{ type: 'GIT', repo: 'x', events: [{ introduced: 'abc' }] }] },
  ],
};

describe('osvRows (ADR-074 §1)', () => {
  it('keeps this ecosystem only, SEMVER/ECOSYSTEM ranges only, and the display fields', () => {
    const rows = osvRows('npm', base)!;
    expect(rows.advisory).toMatchObject({ ecosystem: 'npm', id: 'GHSA-aaaa-bbbb-cccc', aliases: ['CVE-2020-8203'], summary: 'Prototype pollution in lodash', severity: 'high', malicious: false });
    expect(rows.advisory.publishedAt?.toISOString()).toBe('2020-07-15T00:00:00.000Z');
    // lodash-es had a GIT range only: nothing to match by version
    expect(rows.packages).toEqual([{ ecosystem: 'npm', advisoryId: 'GHSA-aaaa-bbbb-cccc', name: 'lodash', ranges: [{ type: 'SEMVER', events: [{ introduced: '0' }, { fixed: '4.17.19' }] }], versions: [] }]);
  });

  it('normalises PyPI names and takes the first line of details without a summary', () => {
    const rows = osvRows('PyPI', { ...base, summary: undefined, details: 'First line\nmore' })!;
    expect(rows.packages.map((p) => p.name)).toEqual(['not-here']);
    expect(rows.advisory.summary).toBe('First line');
  });

  it('skips withdrawn, foreign and malformed records', () => {
    expect(osvRows('npm', { ...base, withdrawn: '2024-02-01T00:00:00Z' })).toBeNull();
    expect(osvRows('PyPI', { ...base, affected: [base.affected[0]] })).toBeNull();
    expect(osvRows('npm', null)).toBeNull();
    expect(osvRows('npm', [])).toBeNull();
    expect(osvRows('npm', { ...base, id: 42 })).toBeNull();
    expect(osvRows('npm', { ...base, affected: 'x' })).toBeNull();
  });

  it('cuts long fields and marks malicious packages critical', () => {
    const rows = osvRows('npm', { ...base, id: 'MAL-2024-1', summary: 'x'.repeat(2_000), aliases: Array.from({ length: 50 }, (_, i) => `A-${i}`), database_specific: {} })!;
    expect(rows.advisory.summary).toHaveLength(500);
    expect(rows.advisory.aliases).toHaveLength(20);
    expect(rows.advisory).toMatchObject({ severity: 'critical', malicious: true });
  });

  it('ignores unknown event keys and keeps a versions list', () => {
    const rows = osvRows('npm', { ...base, affected: [{ package: { ecosystem: 'npm', name: 'x' }, ranges: [{ type: 'ECOSYSTEM', events: [{ bogus: '1' }, { introduced: '1.0.0' }, { last_affected: '1.2.0' }] }], versions: ['1.0.0', 7] }] })!;
    expect(rows.packages[0]).toMatchObject({ ranges: [{ type: 'ECOSYSTEM', events: [{ introduced: '1.0.0' }, { last_affected: '1.2.0' }] }], versions: ['1.0.0'] });
  });
});
