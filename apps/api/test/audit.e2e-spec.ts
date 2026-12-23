import { randomUUID } from 'node:crypto';
import type { PrismaClient } from '../src/generated/prisma/client.js';
import { AuditService } from '../src/modules/audit/audit.service.js';
import { appClient } from './helpers/db.js';

/** SECURITY_ARCHITECTURE §8: the audit record shares the business transaction. */
describe('AuditService (e2e)', () => {
  let prisma: PrismaClient;
  const audit = new AuditService();

  beforeAll(() => {
    prisma = appClient();
  });

  afterAll(async () => {
    await prisma.$disconnect();
  });

  it('commits together with the business change', async () => {
    const requestId = randomUUID();
    await prisma.$transaction(async (tx) => {
      await audit.record(tx, {
        action: 'session.revoked',
        actor: { type: 'SYSTEM' },
        client: { ip: '192.0.2.10', userAgent: 'e2e', requestId },
        metadata: { reason: 'e2e' },
      });
    });
    const row = await prisma.auditLog.findFirstOrThrow({ where: { requestId } });
    expect(row).toMatchObject({ action: 'session.revoked', actorType: 'SYSTEM', ip: '192.0.2.10', metadata: { reason: 'e2e' } });
  });

  it('rolls back with the business change', async () => {
    const requestId = randomUUID();
    await expect(
      prisma.$transaction(async (tx) => {
        await audit.record(tx, { action: 'session.revoked', actor: { type: 'SYSTEM' }, client: { ip: null, userAgent: null, requestId } });
        throw new Error('business operation failed');
      }),
    ).rejects.toThrow('business operation failed');
    await expect(prisma.auditLog.count({ where: { requestId } })).resolves.toBe(0);
  });

  it('a rejected audit write fails the business change too', async () => {
    const suffix = randomUUID().slice(0, 8);
    await expect(
      prisma.$transaction(async (tx) => {
        await tx.user.create({ data: { username: `audit-${suffix}`, email: `audit-${suffix}@example.invalid`, displayName: 'x' } });
        await audit.record(tx, { action: 'user.created', actor: { type: 'SYSTEM' }, metadata: { password: 'leak' } });
      }),
    ).rejects.toThrow(/forbidden audit metadata key/);
    await expect(prisma.user.count({ where: { username: `audit-${suffix}` } })).resolves.toBe(0);
  });
});
