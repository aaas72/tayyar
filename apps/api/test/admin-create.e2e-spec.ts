import { randomBytes } from 'node:crypto';
import {
  AdminCreateRefused,
  createFirstAdmin,
  main,
  parseAdminCreateArgs,
} from '../src/cli/admin-create.js';
import { loadConfig } from '../src/core/config/env.js';
import { loadRootEnv } from '../src/core/config/load-env.js';
import type { PrismaClient } from '../src/generated/prisma/client.js';
import { appClient, attempt } from './helpers/db.js';

/**
 * P2-14 / ADR-036: first ADMIN via CLI. The shared test database already
 * holds ADMINs, so the "empty system" case runs inside an always-rolled-back
 * transaction that first suspends them.
 */
describe('admin:create CLI (e2e)', () => {
  let prisma: PrismaClient;

  beforeAll(() => {
    loadRootEnv();
    prisma = appClient();
  });

  afterAll(async () => {
    await prisma.$disconnect();
  });

  const input = () => {
    const s = randomBytes(4).toString('hex');
    return { username: `boot-${s}`, email: `boot-${s}@example.invalid`, displayName: 'Bootstrap Admin' };
  };

  it('parses and validates arguments', () => {
    expect(parseAdminCreateArgs(['--username', 'Ali', '--email', 'Ali@Example.com', '--name', ' Ali Veli '])).toEqual({
      username: 'ali',
      email: 'ali@example.com',
      displayName: 'Ali Veli',
    });
    expect(() => parseAdminCreateArgs(['--username', 'admin', '--email', 'a@b.co', '--name', 'x'])).toThrow(AdminCreateRefused);
    expect(() => parseAdminCreateArgs(['--username', 'ali'])).toThrow(/--email/);
    expect(() => parseAdminCreateArgs(['--password', 'x'])).toThrow();
  });

  it('on a system without an ACTIVE ADMIN: creates the ADMIN, namespace, link and audit', async () => {
    const config = loadConfig();
    const data = input();
    let created: { userId: string; url: string } | undefined;
    const error = await attempt(prisma, async (tx) => {
      // Other test files create ADMINs in parallel: hold their inserts until this rolls back.
      await tx.$executeRaw`LOCK TABLE users IN SHARE ROW EXCLUSIVE MODE`;
      await tx.user.updateMany({ where: { systemRole: 'ADMIN', status: 'ACTIVE' }, data: { status: 'SUSPENDED' } });
      created = await createFirstAdmin(tx, data, config);
      const user = await tx.user.findUniqueOrThrow({ where: { id: created.userId }, include: { namespace: true } });
      expect(user).toMatchObject({ systemRole: 'ADMIN', status: 'ACTIVE', passwordHash: null, createdById: null });
      expect(user.namespace?.path).toBe(data.username);
      const audit = await tx.auditLog.findFirstOrThrow({ where: { action: 'user.created', targetId: user.id } });
      expect(audit).toMatchObject({ actorType: 'SYSTEM', actorId: null });
      expect(audit.metadata).toMatchObject({ via: 'cli' });
      // a second run in the same state is refused: now there is an ACTIVE ADMIN
      await expect(createFirstAdmin(tx, input(), config)).rejects.toThrow(/ACTIVE ADMIN already exists/);
    });
    expect(error).toBeUndefined();
    expect(created?.url).toMatch(/\/setup-password#token=[A-Za-z0-9_-]{43}$/);
    // rolled back: nothing persisted
    await expect(prisma.user.count({ where: { username: data.username } })).resolves.toBe(0);
  });

  it('refuses while an ACTIVE ADMIN exists, and changes nothing', async () => {
    const data = input();
    const lines: string[] = [];
    const code = await main(['--username', data.username, '--email', data.email, '--name', 'X'], (l) => lines.push(l));
    expect(code).toBe(1);
    expect(lines.join('\n')).toMatch(/refused: an ACTIVE ADMIN already exists/);
    expect(lines.join('\n')).not.toMatch(/setup-password/);
    await expect(prisma.user.count({ where: { username: data.username } })).resolves.toBe(0);
  });

  it('prints usage for invalid arguments', async () => {
    const lines: string[] = [];
    expect(await main(['--username', 'x'], (l) => lines.push(l))).toBe(2);
    expect(lines.join('\n')).toMatch(/usage: admin:create/);
  });
});
