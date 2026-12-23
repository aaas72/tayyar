import { PrismaPg } from '@prisma/adapter-pg';
import { loadConfig } from '../../src/core/config/env.js';
import { loadRootEnv } from '../../src/core/config/load-env.js';
import type { Db } from '../../src/core/prisma/prisma.service.js';
import { PrismaClient } from '../../src/generated/prisma/client.js';
const ROLLBACK = Symbol('rollback');

/** Prisma client connected as the runtime role (tayyar_app). */
export function appClient(): PrismaClient {
  loadRootEnv();
  return new PrismaClient({ adapter: new PrismaPg({ connectionString: loadConfig().DATABASE_URL }) });
}

/** Prisma client connected as the schema owner (tayyar_migrator). Tests only. */
export function migratorClient(): PrismaClient {
  loadRootEnv();
  const url = process.env.MIGRATION_DATABASE_URL;
  if (!url) throw new Error('MIGRATION_DATABASE_URL is required for this test');
  return new PrismaClient({ adapter: new PrismaPg({ connectionString: url }) });
}

/**
 * Runs a statement that is expected to be rejected inside a transaction that
 * is always rolled back (DDL is transactional in PostgreSQL). If a protection
 * ever breaks, the test fails without changing anything.
 * Resolves to the database error, or to undefined if the statement succeeded.
 */
export async function attempt(
  prisma: PrismaClient,
  run: (tx: Db) => Promise<unknown>,
): Promise<Error | undefined> {
  let failure: Error | undefined;
  await prisma
    .$transaction(async (tx) => {
      try {
        await run(tx);
      } catch (error) {
        failure = error as Error;
      }
      throw ROLLBACK;
    })
    .catch((error: unknown) => {
      if (error !== ROLLBACK) throw error;
    });
  return failure;
}
