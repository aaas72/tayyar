import { randomUUID } from 'node:crypto';
import type { PrismaClient } from '../src/generated/prisma/client.js';
import { appClient, attempt, migratorClient } from './helpers/db.js';

/**
 * Phase 2 migration (DATABASE_DESIGN §6): hand-written CHECK constraints and
 * the append-only audit log (acceptance test A14). Every write that must be
 * rejected runs in an always-rolled-back transaction.
 */
describe('Phase 2 schema (e2e)', () => {
  let app: PrismaClient;
  let migrator: PrismaClient;

  beforeAll(() => {
    app = appClient();
    migrator = migratorClient();
  });

  afterAll(async () => {
    await app.$disconnect();
    await migrator.$disconnect();
  });

  const user = (username: string, email = `${randomUUID()}@example.invalid`) => ({
    username,
    email,
    displayName: 'Schema Probe',
  });

  describe('users CHECK constraints', () => {
    it.each([
      ['ab', 'too short'],
      ['a'.repeat(33), 'too long'],
      ['Alice', 'upper case'],
      ['-alice', 'leading hyphen'],
      ['alice-', 'trailing hyphen'],
      ['al--ice', 'double hyphen'],
      ['al_ice', 'underscore'],
      ['alıce', 'non-ASCII'],
    ])('rejects username %j (%s)', async (username) => {
      const error = await attempt(app, (tx) => tx.user.create({ data: user(username) }));
      expect(error?.message).toMatch(/users_username_format/);
    });

    it.each(['abc', 'a'.repeat(32), 'ali-veli', '007'])('accepts username %j', async (username) => {
      const error = await attempt(app, (tx) => tx.user.create({ data: user(username) }));
      expect(error).toBeUndefined();
    });

    it('rejects a non-lower-case email', async () => {
      const error = await attempt(app, (tx) => tx.user.create({ data: user('mixedcase', 'Ali@Example.invalid') }));
      expect(error?.message).toMatch(/users_email_lowercase/);
    });

    it('rejects a USER namespace without a user', async () => {
      const error = await attempt(app, (tx) => tx.namespace.create({ data: { path: 'orphan', kind: 'USER' } }));
      expect(error?.message).toMatch(/namespaces_owner_xor/);
    });
  });

  describe('audit_logs is append-only (A14)', () => {
    let seq: bigint;

    beforeAll(async () => {
      const row = await app.auditLog.create({
        data: { actorType: 'SYSTEM', action: 'test.schema.probe', metadata: { probe: true } },
      });
      seq = row.seq;
    });

    it('tayyar_app can insert and read', async () => {
      await expect(app.auditLog.findUnique({ where: { seq } })).resolves.toMatchObject({ action: 'test.schema.probe' });
    });

    it('tayyar_app cannot UPDATE, DELETE or TRUNCATE', async () => {
      const update = await attempt(app, (tx) => tx.auditLog.update({ where: { seq }, data: { action: 'tampered' } }));
      expect(update?.message).toMatch(/permission denied/i);
      const del = await attempt(app, (tx) => tx.auditLog.delete({ where: { seq } }));
      expect(del?.message).toMatch(/permission denied/i);
      const truncate = await attempt(app, (tx) => tx.$executeRaw`TRUNCATE audit_logs`);
      expect(truncate?.message).toMatch(/permission denied/i);
    });

    it('even the table owner (tayyar_migrator) is stopped by the triggers', async () => {
      const update = await attempt(migrator, (tx) => tx.$executeRaw`UPDATE audit_logs SET action = 'tampered' WHERE seq = ${seq}`);
      expect(update?.message).toMatch(/append-only \(UPDATE rejected\)/);
      const del = await attempt(migrator, (tx) => tx.$executeRaw`DELETE FROM audit_logs WHERE seq = ${seq}`);
      expect(del?.message).toMatch(/append-only \(DELETE rejected\)/);
      const truncate = await attempt(migrator, (tx) => tx.$executeRaw`TRUNCATE audit_logs`);
      expect(truncate?.message).toMatch(/append-only \(TRUNCATE rejected\)/);
    });

    it('the probe row is still there, unchanged', async () => {
      await expect(app.auditLog.findUnique({ where: { seq } })).resolves.toMatchObject({ action: 'test.schema.probe' });
    });
  });
});
