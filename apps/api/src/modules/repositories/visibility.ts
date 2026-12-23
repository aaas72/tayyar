import type { Prisma } from '../../generated/prisma/client.js';
import type { AuthContext } from '../auth/auth.decorators.js';

/**
 * Repositories the caller can read (SECURITY §4.1): own personal ones, those
 * of projects they belong to and those they collaborate on; ADMIN and
 * AUDITOR see all. Deleted repositories and repositories of deleted projects
 * are never included. Shared by the repository list and the profile
 * activity (ADR-047 §4), so both always agree.
 */
export function readableRepositories(auth: AuthContext): Prisma.RepositoryWhereInput {
  const userId = auth.user.id;
  const system = auth.user.systemRole === 'ADMIN' || auth.user.systemRole === 'AUDITOR';
  return {
    AND: [
      { deletedAt: null },
      { OR: [{ namespace: { projectId: null } }, { namespace: { project: { deletedAt: null } } }] },
      system
        ? {}
        : {
            OR: [
              { namespace: { userId } },
              { namespace: { project: { members: { some: { userId } } } } },
              { members: { some: { userId } } },
            ],
          },
    ],
  };
}

/**
 * Templates the caller may start a repository from (ADR-065 §3): their own
 * memberships (personal, project, collaborator) plus company-wide
 * templates. The system-wide read of ADMIN/AUDITOR does not count here: it
 * needs a reason elsewhere. Deleted repositories and those of deleted
 * projects never qualify.
 */
export function usableTemplates(auth: AuthContext): Prisma.RepositoryWhereInput {
  const userId = auth.user.id;
  return {
    AND: [
      { deletedAt: null, templateScope: { not: null } },
      { OR: [{ namespace: { projectId: null } }, { namespace: { project: { deletedAt: null } } }] },
      {
        OR: [
          { templateScope: 'EVERYONE' },
          { namespace: { userId } },
          { namespace: { project: { members: { some: { userId } } } } },
          { members: { some: { userId } } },
        ],
      },
    ],
  };
}

/**
 * Repositories the caller belongs to (ADR-068 §4): own personal ones, those
 * of projects they are a member of and those they collaborate on. Unlike
 * readableRepositories, the system-wide read of ADMIN/AUDITOR does not
 * count: the global code search covers memberships only.
 */
export function memberRepositories(auth: AuthContext): Prisma.RepositoryWhereInput {
  const userId = auth.user.id;
  return {
    AND: [
      { deletedAt: null },
      { OR: [{ namespace: { projectId: null } }, { namespace: { project: { deletedAt: null } } }] },
      {
        OR: [
          { namespace: { userId } },
          { namespace: { project: { members: { some: { userId } } } } },
          { members: { some: { userId } } },
        ],
      },
    ],
  };
}
