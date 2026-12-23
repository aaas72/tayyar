import type { AuditService } from '../audit/audit.service.js';
import type { AuthContext } from '../auth/auth.decorators.js';
import type { PrismaService } from '../../core/prisma/prisma.service.js';
import { resolveAccess } from './access-policy.js';
import { MembershipService } from './membership.service.js';
import type { ResourceGrant } from './permission.guard.js';

/**
 * Defence in depth (SYSTEM_ARCHITECTURE §5.3/4): the service refuses a
 * change even when it is reached without the guard's decision, before it
 * touches the database.
 */
describe('MembershipService second check', () => {
  const tx = new Proxy({}, { get: () => { throw new Error('database touched'); } });
  const prisma = { $transaction: (fn: (db: unknown) => unknown) => fn(tx) } as unknown as PrismaService;
  const service = new MembershipService(prisma, {} as AuditService);
  const auth = { via: 'session', user: { id: 'me', username: 'me', systemRole: 'USER' } } as unknown as AuthContext;
  const client = { ip: null, userAgent: null, requestId: 'x' };
  const ctx = { kind: 'project' as const, projectId: 'p1' };
  const grant = (role: 'DEVELOPER' | null, systemRole: 'USER' | 'ADMIN' = 'USER'): ResourceGrant => ({
    resource: { ctx, namespaceId: 'n1', label: 'p' },
    access: resolveAccess({ userId: 'me', systemRole }, ctx, { projectRole: role, collaboratorRole: null }),
    override: null,
  });

  it('a visible resource without member.manage → 403 for every change', async () => {
    await expect(service.add(grant('DEVELOPER'), auth, 'x', 'REPORTER', client)).rejects.toMatchObject({ status: 403 });
    await expect(service.changeRole(grant('DEVELOPER'), auth, 'other', 'REPORTER', client)).rejects.toMatchObject({ status: 403 });
    await expect(service.remove(grant('DEVELOPER'), auth, 'other', client)).rejects.toMatchObject({ status: 403 });
  });

  it('a hidden resource → 404', async () => {
    await expect(service.remove(grant(null), auth, 'other', client)).rejects.toMatchObject({ status: 404 });
  });

  it('an ADMIN override without a recorded reason → 403', async () => {
    await expect(service.add(grant(null, 'ADMIN'), auth, 'x', 'REPORTER', client)).rejects.toMatchObject({ status: 403 });
  });
});
