import { randomUUID } from 'node:crypto';
import type { PrismaClient } from '../src/generated/prisma/client.js';
import { appClient, attempt } from './helpers/db.js';

/**
 * ADR-028 / ARCHITECTURE_REVIEW C4: the API connects as the least-privileged
 * `tayyar_app` role, which can read and write rows but cannot change the schema.
 * Runs against the real PostgreSQL from docker-compose (pnpm db:up).
 */
describe('Database roles (e2e)', () => {
  let prisma: PrismaClient;

  beforeAll(() => {
    prisma = appClient();
  });

  afterAll(async () => {
    await prisma.$disconnect();
  });

  it('the API connects as tayyar_app, which is not a superuser', async () => {
    const [row] = await prisma.$queryRaw<
      { current_user: string; rolsuper: boolean; rolcreatedb: boolean; rolcreaterole: boolean }[]
    >`SELECT current_user, rolsuper, rolcreatedb, rolcreaterole FROM pg_roles WHERE rolname = current_user`;
    expect(row).toEqual({
      current_user: 'tayyar_app',
      rolsuper: false,
      rolcreatedb: false,
      rolcreaterole: false,
    });
  });

  it('the schema and its tables are owned by tayyar_migrator (migrations ran as the migrator)', async () => {
    const rows = await prisma.$queryRaw<{ name: string; owner: string }[]>`
      SELECT 'schema:public' AS name, nspowner::regrole::text AS owner FROM pg_namespace WHERE nspname = 'public'
      UNION ALL
      SELECT 'table:' || tablename, tableowner FROM pg_tables WHERE schemaname = 'public'
      ORDER BY 1`;
    expect(rows.length).toBeGreaterThanOrEqual(3);
    for (const row of rows) expect(row).toMatchObject({ owner: 'tayyar_migrator' });
  });

  it('tayyar_app cannot create tables', async () => {
    const error = await attempt(prisma, (tx) => tx.$executeRaw`CREATE TABLE tayyar_app_probe (id int)`);
    expect(error?.message).toMatch(/permission denied/i);
  });

  it('tayyar_app cannot drop or alter existing tables', async () => {
    const drop = await attempt(prisma, (tx) => tx.$executeRaw`DROP TABLE users`);
    expect(drop?.message).toMatch(/must be owner/i);
    const alter = await attempt(prisma, (tx) => tx.$executeRaw`ALTER TABLE users ADD COLUMN probe int`);
    expect(alter?.message).toMatch(/must be owner/i);
  });

  it('tayyar_app cannot read or rewrite the migration history', async () => {
    const read = await attempt(prisma, (tx) => tx.$queryRaw`SELECT count(*) FROM _prisma_migrations`);
    expect(read?.message).toMatch(/permission denied/i);
    const del = await attempt(prisma, (tx) => tx.$executeRaw`DELETE FROM _prisma_migrations`);
    expect(del?.message).toMatch(/permission denied/i);
  });

  it('tayyar_app can create, read, update and delete rows', async () => {
    const suffix = randomUUID().slice(0, 8);
    const created = await prisma.user.create({
      data: { email: `probe-${suffix}@example.invalid`, username: `probe-${suffix}`, displayName: 'Probe' },
    });
    try {
      const updated = await prisma.user.update({ where: { id: created.id }, data: { displayName: 'Probe 2' } });
      expect(updated.displayName).toBe('Probe 2');
      await expect(prisma.user.findUnique({ where: { id: created.id } })).resolves.toMatchObject({
        username: `probe-${suffix}`,
      });
    } finally {
      await prisma.user.delete({ where: { id: created.id } });
    }
    await expect(prisma.user.findUnique({ where: { id: created.id } })).resolves.toBeNull();
  });
});
