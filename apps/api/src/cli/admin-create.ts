/**
 * Creates the first ADMIN (ADR-036). There is no HTTP route for this: run it
 * on the server.
 *
 *   pnpm admin:create --username ali --email ali@example.com --name "Ali Veli"
 *   docker compose exec api node dist/cli/admin-create.js --username ... (stack)
 *
 * Refused while an ACTIVE ADMIN exists. The user gets no password; the
 * activation link is written to this terminal once (it is the delivery
 * channel, not a log). With MFA_ENABLED and MFA_ENFORCE the first login then
 * requires MFA enrollment.
 */
import { parseArgs } from 'node:util';
import { PrismaPg } from '@prisma/adapter-pg';
import { DisplayNameSchema, EmailSchema, UsernameSchema, RESERVED_NAMES } from '@tayyar/shared';
import { z } from 'zod';
import { PrismaClient } from '../generated/prisma/client.js';
import { systemClock } from '../core/clock/clock.js';
import { EnvValidationError, loadConfig, type AppConfig } from '../core/config/env.js';
import { loadRootEnv } from '../core/config/load-env.js';
import type { Db } from '../core/prisma/prisma.service.js';
import { AuditService } from '../modules/audit/audit.service.js';
import { ResetTokenService } from '../modules/auth/reset-token.service.js';
import { ADVISORY_LOCKS } from '../core/locks/advisory-locks.js';

/** Serialises concurrent runs (transaction-scoped advisory lock). */

export const AdminCreateInputSchema = z.object({
  username: UsernameSchema,
  email: EmailSchema,
  displayName: DisplayNameSchema,
});
export type AdminCreateInput = z.infer<typeof AdminCreateInputSchema>;

export class AdminCreateRefused extends Error {}

export function parseAdminCreateArgs(argv: string[]): AdminCreateInput {
  const { values } = parseArgs({
    args: argv,
    options: {
      username: { type: 'string' },
      email: { type: 'string' },
      name: { type: 'string' },
    },
    strict: true,
    allowPositionals: false,
  });
  const parsed = AdminCreateInputSchema.safeParse({
    username: values.username,
    email: values.email,
    displayName: values.name,
  });
  if (!parsed.success) {
    const problems = parsed.error.issues.map((i) => `--${i.path[0] === 'displayName' ? 'name' : String(i.path[0])}: ${i.message}`);
    throw new AdminCreateRefused(`invalid arguments\n  ${problems.join('\n  ')}`);
  }
  return parsed.data;
}

/** What the operator is told after the link: MFA only when it will be asked. */
export function activationHint(config: Pick<AppConfig, 'MFA_ENABLED' | 'MFA_ENFORCE'>): string {
  return config.MFA_ENABLED && config.MFA_ENFORCE
    ? 'Open it to set the password; the first login then requires setting up MFA.'
    : 'Open it to set the password, then sign in.';
}

/**
 * The work, on a transaction client (so tests can run it in a transaction
 * that is rolled back). Returns the activation link.
 */
export async function createFirstAdmin(
  db: Db,
  input: AdminCreateInput,
  config: AppConfig,
): Promise<{ userId: string; url: string; expiresAt: string }> {
  await db.$executeRaw`SELECT pg_advisory_xact_lock(${ADVISORY_LOCKS.adminCreate})`;
  const active = await db.user.count({ where: { systemRole: 'ADMIN', status: 'ACTIVE' } });
  if (active > 0) throw new AdminCreateRefused('an ACTIVE ADMIN already exists; create users from the web UI');
  if (RESERVED_NAMES.has(input.username)) throw new AdminCreateRefused('username is reserved');
  const clash = await db.user.findFirst({
    where: { OR: [{ username: input.username }, { email: input.email }] },
    select: { id: true },
  });
  if (clash || (await db.namespace.findUnique({ where: { path: input.username }, select: { id: true } }))) {
    throw new AdminCreateRefused('username or e-mail already in use');
  }
  const user = await db.user.create({ data: { ...input, systemRole: 'ADMIN' } });
  await db.namespace.create({ data: { path: user.username, kind: 'USER', userId: user.id } });
  const link = await new ResetTokenService(systemClock, config).issue(db, user.id, 'ACTIVATION', null);
  await new AuditService().record(db, {
    action: 'user.created',
    actor: { type: 'SYSTEM' },
    target: { type: 'user', id: user.id },
    metadata: { username: user.username, systemRole: 'ADMIN', via: 'cli' },
  });
  return { userId: user.id, url: link.url, expiresAt: link.expiresAt };
}

export async function main(argv: string[], out: (line: string) => void): Promise<number> {
  let input: AdminCreateInput;
  let config: AppConfig;
  try {
    loadRootEnv();
    config = loadConfig();
    input = parseAdminCreateArgs(argv);
  } catch (error) {
    if (error instanceof AdminCreateRefused || error instanceof EnvValidationError) {
      out(`admin:create: ${error.message}`);
      out('usage: admin:create --username <name> --email <address> --name "<display name>"');
      return 2;
    }
    throw error;
  }
  const prisma = new PrismaClient({ adapter: new PrismaPg({ connectionString: config.DATABASE_URL }) });
  try {
    const link = await prisma.$transaction((tx) => createFirstAdmin(tx, input, config));
    out(`ADMIN "${input.username}" created. Activation link (shown once, valid until ${link.expiresAt}):`);
    out('');
    out(`  ${link.url}`);
    out('');
    out(activationHint(config));
    return 0;
  } catch (error) {
    if (error instanceof AdminCreateRefused) {
      out(`admin:create: refused: ${error.message}`);
      return 1;
    }
    throw error;
  } finally {
    await prisma.$disconnect();
  }
}

// Run only when executed directly, not when imported by tests.
if (import.meta.url === `file://${process.argv[1]}`) {
  process.exitCode = await main(process.argv.slice(2), (line) => process.stdout.write(`${line}\n`));
}
