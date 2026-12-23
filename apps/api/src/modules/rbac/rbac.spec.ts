import { decide, effectiveRole, resolveAccess, type Actor, type ResourceContext } from './access-policy.js';
import { checkMemberChange } from './member-rules.js';
import { PERMISSIONS, maxRole, roleHas, type Permission, type Role } from './permissions.js';

/**
 * B1: SECURITY_ARCHITECTURE §4.2, copied cell by cell. If the code and this
 * table disagree, one of them changed without the other (ADR-016).
 * Columns: REPORTER, DEVELOPER, MAINTAINER, OWNER.
 */
const DOCUMENTED_MATRIX: Record<Permission, [boolean, boolean, boolean, boolean]> = {
  'project.read': [true, true, true, true],
  'repository.read': [true, true, true, true],
  'comment.create': [true, true, true, true],
  'issue.create': [true, true, true, true],
  'issue.triage': [false, true, true, true],
  'ci.run': [false, true, true, true],
  'repository.push': [false, true, true, true],
  'pull_request.create': [false, true, true, true],
  'review.approve': [false, true, true, true],
  'pull_request.merge': [false, true, true, true],
  'branch.protected.push': [false, false, true, true],
  'release.manage': [false, false, true, true],
  'tag.create': [false, false, true, true],
  'repository.settings': [false, false, true, true],
  'branch_protection.manage': [false, false, true, true],
  'security_alert.manage': [false, false, true, true],
  'repository.create': [false, false, true, true],
  'member.manage': [false, false, true, true],
  'repository.delete': [false, false, false, true],
  'repository.transfer': [false, false, false, true],
  'repository.archive': [false, false, false, true],
  'project.delete': [false, false, false, true],
  'project.settings': [false, false, false, true],
};
const COLUMNS: Role[] = ['REPORTER', 'DEVELOPER', 'MAINTAINER', 'OWNER'];

const ME = '00000000-0000-7000-8000-000000000001';
const OTHER = '00000000-0000-7000-8000-000000000002';
const user = (systemRole: Actor['systemRole'] = 'USER'): Actor => ({ userId: ME, systemRole });
const none = { projectRole: null, collaboratorRole: null };
const personal = (owner: string, isArchived = false): ResourceContext => ({
  kind: 'repository',
  repositoryId: 'r1',
  namespaceKind: 'USER',
  ownerUserId: owner,
  projectId: null,
  isArchived,
});
const projectRepo = (isArchived = false): ResourceContext => ({
  kind: 'repository',
  repositoryId: 'r2',
  namespaceKind: 'PROJECT',
  ownerUserId: null,
  projectId: 'p1',
  isArchived,
});
const project: ResourceContext = { kind: 'project', projectId: 'p1' };

describe('permission matrix (B1)', () => {
  it('lists exactly the documented permissions', () => {
    expect([...PERMISSIONS].sort()).toEqual(Object.keys(DOCUMENTED_MATRIX).sort());
  });

  const cells = Object.entries(DOCUMENTED_MATRIX).flatMap(([permission, row]) =>
    COLUMNS.map((role, i) => [role, permission as Permission, row[i]!] as const),
  );
  it.each(cells)('%s × %s = %s', (role, permission, expected) => {
    expect(roleHas(role, permission)).toBe(expected);
    // The same answer through the full policy, as a project repository member.
    const access = resolveAccess(user(), projectRepo(), { projectRole: role, collaboratorRole: null });
    expect(access.permissions.has(permission)).toBe(expected);
  });

  it('no role means no permission at all', () => {
    for (const p of PERMISSIONS) expect(roleHas(null, p)).toBe(false);
  });
});

describe('effective role (B2)', () => {
  it('the personal namespace owner is OWNER; nobody else is', () => {
    expect(effectiveRole(user(), personal(ME), none)).toBe('OWNER');
    expect(effectiveRole(user(), personal(OTHER), none)).toBeNull();
  });

  it('is the highest of project role and collaborator role', () => {
    expect(effectiveRole(user(), projectRepo(), { projectRole: 'REPORTER', collaboratorRole: 'MAINTAINER' })).toBe('MAINTAINER');
    expect(effectiveRole(user(), projectRepo(), { projectRole: 'OWNER', collaboratorRole: 'REPORTER' })).toBe('OWNER');
    expect(effectiveRole(user(), personal(OTHER), { projectRole: null, collaboratorRole: 'DEVELOPER' })).toBe('DEVELOPER');
  });

  it('a project role does not leak into personal repositories', () => {
    expect(effectiveRole(user(), personal(OTHER), { projectRole: 'OWNER', collaboratorRole: null })).toBeNull();
  });

  it('a project context uses only the project role', () => {
    expect(effectiveRole(user(), project, { projectRole: 'DEVELOPER', collaboratorRole: 'MAINTAINER' })).toBe('DEVELOPER');
  });

  it('maxRole', () => {
    expect(maxRole()).toBeNull();
    expect(maxRole(null, 'REPORTER', undefined, 'DEVELOPER')).toBe('DEVELOPER');
  });
});

describe('visibility and decisions (B3, B6)', () => {
  it('a stranger cannot see the resource: hidden, not forbidden', () => {
    for (const ctx of [personal(OTHER), projectRepo(), project]) {
      const access = resolveAccess(user(), ctx, none);
      expect(access.visible).toBe(false);
      expect(decide(access, 'repository.read')).toBe('hidden');
      expect(decide(access, 'member.manage')).toBe('hidden');
    }
    for (const role of ['PROJECT_MANAGER', 'USER'] as const) {
      expect(resolveAccess(user(role), projectRepo(), none).visible).toBe(false);
    }
  });

  it('a visible resource without the permission is forbidden', () => {
    const access = resolveAccess(user(), projectRepo(), { projectRole: 'REPORTER', collaboratorRole: null });
    expect(decide(access, 'repository.read')).toBe('allow');
    expect(decide(access, 'repository.push')).toBe('forbidden');
  });

  it('ADMIN and AUDITOR read everything, marked as system access', () => {
    for (const role of ['ADMIN', 'AUDITOR'] as const) {
      for (const ctx of [personal(OTHER), projectRepo(), project]) {
        const access = resolveAccess(user(role), ctx, none);
        expect(access.viaSystemRole).toBe(true);
        expect(decide(access, ctx.kind === 'project' ? 'project.read' : 'repository.read')).toBe('allow');
        expect(decide(access, 'repository.push')).toBe('forbidden');
        expect(decide(access, 'repository.settings')).toBe('forbidden');
        expect(decide(access, 'pull_request.merge')).toBe('forbidden');
      }
    }
  });

  it('only ADMIN may manage without membership, and only with a reason', () => {
    const admin = resolveAccess(user('ADMIN'), personal(OTHER), none);
    expect(decide(admin, 'member.manage')).toBe('needs_reason');
    expect(decide(admin, 'repository.delete')).toBe('needs_reason');
    expect(decide(admin, 'repository.transfer')).toBe('needs_reason');
    expect(decide(admin, 'repository.archive')).toBe('needs_reason');
    const auditor = resolveAccess(user('AUDITOR'), personal(OTHER), none);
    expect(decide(auditor, 'member.manage')).toBe('forbidden');
  });

  it('an ADMIN who is a member acts through the role, not an override', () => {
    const access = resolveAccess(user('ADMIN'), projectRepo(), { projectRole: 'MAINTAINER', collaboratorRole: null });
    expect(access.viaSystemRole).toBe(false);
    expect(decide(access, 'member.manage')).toBe('allow');
    expect(decide(access, 'repository.push')).toBe('allow');
    expect(decide(access, 'repository.delete')).toBe('needs_reason');
  });

  it('the owner of a personal repository has every permission', () => {
    const access = resolveAccess(user(), personal(ME), none);
    for (const p of PERMISSIONS) expect(decide(access, p)).toBe('allow');
  });
});

describe('namespaces as places to create repositories (Phase 4)', () => {
  const userNs = (owner: string): ResourceContext => ({ kind: 'namespace', namespaceKind: 'USER', ownerUserId: owner, projectId: null });
  const projectNs: ResourceContext = { kind: 'namespace', namespaceKind: 'PROJECT', ownerUserId: null, projectId: 'p1' };

  it('the owner creates in their personal namespace; others do not see it', () => {
    expect(decide(resolveAccess(user(), userNs(ME), none), 'repository.create')).toBe('allow');
    expect(decide(resolveAccess(user(), userNs(OTHER), none), 'repository.create')).toBe('hidden');
    expect(decide(resolveAccess(user(), userNs(OTHER), { projectRole: 'OWNER', collaboratorRole: 'MAINTAINER' }), 'repository.create')).toBe(
      'hidden',
    );
  });

  it('in a project namespace MAINTAINER and up create; DEVELOPER may not; outsiders do not see it', () => {
    const as = (projectRole: Role | null) => decide(resolveAccess(user(), projectNs, { projectRole, collaboratorRole: null }), 'repository.create');
    expect(as('OWNER')).toBe('allow');
    expect(as('MAINTAINER')).toBe('allow');
    expect(as('DEVELOPER')).toBe('forbidden');
    expect(as(null)).toBe('hidden');
  });

  it('ADMIN and AUDITOR have no create override', () => {
    for (const role of ['ADMIN', 'AUDITOR'] as const) {
      for (const ctx of [userNs(OTHER), projectNs]) expect(decide(resolveAccess(user(role), ctx, none), 'repository.create')).toBe('forbidden');
    }
  });
});

describe('archived repositories', () => {
  it('stay readable and manageable, but refuse every write', () => {
    const access = resolveAccess(user(), personal(ME, true), none);
    expect(decide(access, 'repository.read')).toBe('allow');
    expect(decide(access, 'member.manage')).toBe('allow');
    expect(decide(access, 'repository.settings')).toBe('allow');
    for (const p of ['repository.push', 'pull_request.create', 'pull_request.merge', 'comment.create', 'tag.create', 'issue.create', 'issue.triage', 'ci.run'] as const) {
      expect(decide(access, p)).toBe('forbidden');
    }
  });
});

describe('membership change rules (B8)', () => {
  const change = (actorRole: Role | null, current: Role | null, next: Role | null, extra = {}) =>
    checkMemberChange({ actorRole, current, next, override: false, self: false, ...extra });

  it('OWNER may grant, change and remove any role, OWNER included', () => {
    expect(change('OWNER', null, 'OWNER')).toBe('ok');
    expect(change('OWNER', 'OWNER', 'DEVELOPER')).toBe('ok');
    expect(change('OWNER', 'MAINTAINER', null)).toBe('ok');
  });

  it('MAINTAINER manages only roles below their own', () => {
    expect(change('MAINTAINER', null, 'DEVELOPER')).toBe('ok');
    expect(change('MAINTAINER', 'REPORTER', 'DEVELOPER')).toBe('ok');
    expect(change('MAINTAINER', 'DEVELOPER', null)).toBe('ok');
    expect(change('MAINTAINER', null, 'MAINTAINER')).toBe('role_not_allowed');
    expect(change('MAINTAINER', null, 'OWNER')).toBe('role_not_allowed');
    expect(change('MAINTAINER', 'MAINTAINER', 'REPORTER')).toBe('role_not_allowed');
    expect(change('MAINTAINER', 'OWNER', null)).toBe('role_not_allowed');
  });

  it('DEVELOPER and REPORTER manage nobody, but anyone may leave', () => {
    expect(change('DEVELOPER', null, 'REPORTER')).toBe('role_not_allowed');
    expect(change('REPORTER', 'REPORTER', null)).toBe('role_not_allowed');
    expect(change('REPORTER', 'REPORTER', null, { self: true })).toBe('ok');
    expect(change('MAINTAINER', 'MAINTAINER', 'OWNER', { self: true })).toBe('role_not_allowed');
  });

  it('an ADMIN override may set any role, except their own', () => {
    expect(change(null, null, 'OWNER', { override: true })).toBe('ok');
    expect(change(null, 'OWNER', 'REPORTER', { override: true })).toBe('ok');
    expect(change(null, null, 'OWNER', { override: true, self: true })).toBe('self_change_not_allowed');
    expect(change('REPORTER', 'REPORTER', 'OWNER', { override: true, self: true })).toBe('self_change_not_allowed');
    expect(change('REPORTER', 'REPORTER', null, { override: true, self: true })).toBe('ok');
  });

  it('nobody adds themselves; an OWNER may step down', () => {
    expect(change('OWNER', null, 'OWNER', { self: true })).toBe('self_change_not_allowed');
    expect(change('OWNER', 'OWNER', 'MAINTAINER', { self: true })).toBe('ok');
  });
});
