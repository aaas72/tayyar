import { describe, expect, it } from 'vitest';
import {
  CreateBranchProtectionSchema,
  PROTECTION_DEFAULTS,
  UpdateBranchProtectionSchema,
  effectiveProtection,
  isValidBranchPattern,
  matchesBranchPattern,
  meetsMergeRole,
  protectionRefusal,
  type ProtectionRuleFields,
} from './protection.js';

const rule = (pattern: string, extra: Partial<ProtectionRuleFields> = {}) => ({ pattern, ...PROTECTION_DEFAULTS, ...extra });

describe('branch patterns (ADR-043 §2)', () => {
  it.each([
    ['main', 'main', true],
    ['main', 'main2', false],
    ['main', 'x/main', false],
    ['release/*', 'release/1.0', true],
    ['release/*', 'release/1.0/hotfix', false],
    ['release/**', 'release/1.0/hotfix', true],
    ['**', 'any/thing/at/all', true],
    ['*', 'feature/x', false],
    ['*', 'main', true],
    ['feat-*', 'feat-login', true],
    ['v1.*', 'v1x2', false],
    ['v1.*', 'v1.2', true],
    ['a+b', 'aab', false],
    ['a+b', 'a+b', true],
    ['**/hotfix', 'r/1/hotfix', true],
    ['**/hotfix', 'hotfix', false],
  ])('%s against %s → %s', (pattern, branch, expected) => {
    expect(matchesBranchPattern(pattern, branch)).toBe(expected);
  });

  it.each(['main', 'release/*', 'release/**', '*', '**', 'feat-*-x', 'a.b'])('accepts %s', (p) => {
    expect(isValidBranchPattern(p)).toBe(true);
  });

  it.each(['', '***', 'a..b', '/main', 'main/', 'a b', 'a~b', 'a?b', 'a[b', '-x', 'x.lock', '.hidden', 'x'.repeat(256)])('refuses %j', (p) => {
    expect(isValidBranchPattern(p)).toBe(false);
  });
});

describe('effectiveProtection (ADR-043 §3)', () => {
  it('null when no rule matches', () => {
    expect(effectiveProtection([rule('release/*')], 'main')).toBeNull();
  });

  it('a single rule is taken as it is', () => {
    expect(effectiveProtection([rule('main')], 'main')).toEqual({ patterns: ['main'], ...PROTECTION_DEFAULTS });
  });

  it('several matching rules combine to the strictest value of each field', () => {
    const loose = rule('**', {
      requirePullRequest: false,
      requiredApprovals: 0,
      dismissStaleApprovals: false,
      blockOnChangesRequested: false,
      allowForcePush: true,
      allowDeletion: true,
      pushMinRole: 'DEVELOPER',
      mergeMinRole: 'OWNER',
      requiredStatusChecks: ['ci/lint', 'ci/build'],
    });
    const strict = rule('main', { requiredApprovals: 3, pushMinRole: 'OWNER', mergeMinRole: 'DEVELOPER', requiredStatusChecks: ['ci/build', 'ci/test'], requireCodeOwnerReview: true });
    expect(effectiveProtection([loose, strict, rule('other')], 'main')).toEqual({
      patterns: ['**', 'main'],
      requirePullRequest: true,
      requiredApprovals: 3,
      dismissStaleApprovals: true,
      blockOnChangesRequested: true,
      // one rule asking for code owners is enough (ADR-073 §6)
      requireCodeOwnerReview: true,
      allowForcePush: false,
      allowDeletion: false,
      pushMinRole: 'OWNER',
      mergeMinRole: 'OWNER',
      // every rule's checks are required
      requiredStatusChecks: ['ci/build', 'ci/lint', 'ci/test'],
    });
  });

  it('required checks are status contexts, unique and sorted, at most 20', () => {
    expect(CreateBranchProtectionSchema.parse({ pattern: 'main', requiredStatusChecks: ['ci/test', ' ci ', 'ci/test'] }).requiredStatusChecks).toEqual(['ci', 'ci/test']);
    for (const bad of ['', 'ci/', '/ci', 'ci build', 'ci//x', 'x'.repeat(101)]) {
      expect(CreateBranchProtectionSchema.safeParse({ pattern: 'main', requiredStatusChecks: [bad] }).success).toBe(false);
    }
    expect(CreateBranchProtectionSchema.safeParse({ pattern: 'main', requiredStatusChecks: Array.from({ length: 21 }, (_, i) => `ci/j${i}`) }).success).toBe(false);
  });

  it('adding a loose rule never loosens an existing one', () => {
    const strict = [rule('main')];
    const withLoose = [...strict, rule('*', { requirePullRequest: false, allowDeletion: true, allowForcePush: true, requiredApprovals: 0 })];
    expect(effectiveProtection(withLoose, 'main')).toMatchObject({ requirePullRequest: true, allowDeletion: false, allowForcePush: false, requiredApprovals: 1 });
  });
});

describe('protectionRefusal (ADR-043 §4–5)', () => {
  const p = (extra: Partial<ProtectionRuleFields> = {}) => effectiveProtection([rule('main', extra)], 'main');

  it('an unprotected branch refuses nothing', () => {
    expect(protectionRefusal(null, 'delete', 'DEVELOPER')).toBeNull();
    expect(protectionRefusal(null, 'force', 'DEVELOPER')).toBeNull();
  });

  it('defaults: no deletion, no force push, no direct push, not even for the owner', () => {
    expect(protectionRefusal(p(), 'delete', 'OWNER')).toBe('deletion');
    expect(protectionRefusal(p(), 'force', 'OWNER')).toBe('force_push');
    expect(protectionRefusal(p(), 'update', 'OWNER')).toBe('pull_request_required');
  });

  it('creating needs the push role; the pull request rule does not block Maintainers', () => {
    expect(protectionRefusal(p(), 'create', 'MAINTAINER')).toBeNull();
    expect(protectionRefusal(p(), 'create', 'DEVELOPER')).toBe('push_role');
  });

  it('a Developer allowed to push and to delete cannot delete and re-create past the pull request rule (G4)', () => {
    const loose = p({ pushMinRole: 'DEVELOPER', allowDeletion: true });
    expect(protectionRefusal(loose, 'delete', 'DEVELOPER')).toBeNull();
    expect(protectionRefusal(loose, 'create', 'DEVELOPER')).toBe('creation');
    expect(protectionRefusal(loose, 'create', 'MAINTAINER')).toBeNull();
    expect(protectionRefusal(p({ pushMinRole: 'DEVELOPER', requirePullRequest: false }), 'create', 'DEVELOPER')).toBeNull();
  });

  it('without the pull request rule a direct push needs the push role', () => {
    const open = p({ requirePullRequest: false });
    expect(protectionRefusal(open, 'update', 'MAINTAINER')).toBeNull();
    expect(protectionRefusal(open, 'update', 'DEVELOPER')).toBe('push_role');
    expect(protectionRefusal(p({ requirePullRequest: false, pushMinRole: 'DEVELOPER' }), 'update', 'DEVELOPER')).toBeNull();
    expect(protectionRefusal(p({ requirePullRequest: false, pushMinRole: 'DEVELOPER' }), 'update', 'REPORTER')).toBe('push_role');
  });

  it('force push needs allowForcePush, no pull request rule and the push role', () => {
    expect(protectionRefusal(p({ allowForcePush: true }), 'force', 'OWNER')).toBe('pull_request_required');
    const force = p({ allowForcePush: true, requirePullRequest: false });
    expect(protectionRefusal(force, 'force', 'MAINTAINER')).toBeNull();
    expect(protectionRefusal(force, 'force', 'DEVELOPER')).toBe('push_role');
  });

  it('deletion needs allowDeletion and the push role', () => {
    const del = p({ allowDeletion: true });
    expect(protectionRefusal(del, 'delete', 'MAINTAINER')).toBeNull();
    expect(protectionRefusal(del, 'delete', 'DEVELOPER')).toBe('push_role');
    expect(protectionRefusal(del, 'delete', null)).toBe('push_role');
  });

  it('merge role', () => {
    expect(meetsMergeRole(null, 'DEVELOPER')).toBe(true);
    expect(meetsMergeRole(p(), 'DEVELOPER')).toBe(true);
    expect(meetsMergeRole(p({ mergeMinRole: 'MAINTAINER' }), 'DEVELOPER')).toBe(false);
    expect(meetsMergeRole(p({ mergeMinRole: 'MAINTAINER' }), 'OWNER')).toBe(true);
    expect(meetsMergeRole(p(), 'REPORTER')).toBe(false);
    expect(meetsMergeRole(p(), null)).toBe(false);
  });
});

describe('rule schemas', () => {
  it('create: pattern only, the rest optional; unknown keys refused', () => {
    expect(CreateBranchProtectionSchema.parse({ pattern: ' main ' })).toEqual({ pattern: 'main' });
    expect(CreateBranchProtectionSchema.safeParse({ pattern: 'main', bypass: true }).success).toBe(false);
    expect(CreateBranchProtectionSchema.safeParse({ pattern: 'main', requiredApprovals: 11 }).success).toBe(false);
    expect(CreateBranchProtectionSchema.safeParse({ pattern: 'main', pushMinRole: 'REPORTER' }).success).toBe(false);
    expect(CreateBranchProtectionSchema.safeParse({ pattern: 'a..b' }).success).toBe(false);
  });

  it('update: at least one field', () => {
    expect(UpdateBranchProtectionSchema.safeParse({}).success).toBe(false);
    expect(UpdateBranchProtectionSchema.parse({ allowDeletion: true })).toEqual({ allowDeletion: true });
  });
});
