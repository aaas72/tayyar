import { readFileSync } from 'node:fs';
import { z } from 'zod';

const AbsolutePath = z.string().regex(/^\/(?!.*(?:^|\/)\.\.(?:\/|$))/, 'absolute');

/** A command as a JSON argv array; the program is an absolute path (no PATH lookup, no shell). */
const Argv = z
  .string()
  .transform((v, ctx) => {
    try {
      return JSON.parse(v) as unknown;
    } catch {
      ctx.addIssue({ code: 'custom', message: 'argv' });
      return z.NEVER;
    }
  })
  .refine(
    (argv): argv is string[] =>
      Array.isArray(argv) &&
      argv.length >= 1 &&
      argv.length <= 32 &&
      argv.every((a) => typeof a === 'string' && a.length >= 1 && a.length <= 512 && !/[\0\n]/.test(a)) &&
      (argv[0] as string).startsWith('/'),
    'argv',
  )
  .transform((argv) => argv as string[]);

const BackupEnvSchema = z.object({
  BACKUP_DIR: AbsolutePath,
  /** Owner of the schema (tayyar_migrator): tayyar_app cannot read every sequence (ADR-050 §8). */
  BACKUP_DATABASE_URL: z.url({ protocol: /^postgres(ql)?$/ }),
  BACKUP_ENCRYPTION_KEY: z
    .base64()
    .transform((v) => Buffer.from(v, 'base64'))
    .refine((b) => b.length === 32, 'length'),
  BACKUP_RETENTION_DAYS: z.coerce.number().int().min(31).max(3650).default(90),
  BACKUP_FREEZE_GRACE_SECONDS: z.coerce.number().int().min(0).max(120).default(5),
  PG_DUMP_COMMAND: Argv.default(['/usr/bin/pg_dump']),
  PG_RESTORE_COMMAND: Argv.default(['/usr/bin/pg_restore']),
});

export type BackupConfig = Readonly<{
  dir: string;
  databaseUrl: string;
  key: Buffer;
  retentionDays: number;
  freezeGraceSeconds: number;
  pgDump: readonly string[];
  pgRestore: readonly string[];
}>;

export class BackupConfigError extends Error {}

/**
 * Settings of the backup, restore and reconcile commands (ADR-050). Only
 * these commands read them, so the API starts without backup secrets. The
 * key comes only from BACKUP_ENCRYPTION_KEY_FILE; BACKUP_DATABASE_URL may
 * come from a file too and falls back to MIGRATION_DATABASE_URL.
 * Messages name variables, never values.
 */
export function loadBackupConfig(env: Record<string, string | undefined> = process.env): BackupConfig {
  const problems: string[] = [];
  const nonEmpty = Object.fromEntries(Object.entries(env).filter(([, v]) => v !== undefined && v !== ''));
  const read = (name: string): string | undefined => {
    const file = nonEmpty[`${name}_FILE`];
    if (!file) return undefined;
    try {
      return readFileSync(file, 'utf8').trim();
    } catch {
      problems.push(`${name}_FILE: file cannot be read`);
      return undefined;
    }
  };
  if (nonEmpty.BACKUP_ENCRYPTION_KEY) problems.push('BACKUP_ENCRYPTION_KEY: not allowed, use BACKUP_ENCRYPTION_KEY_FILE');
  if (nonEmpty.BACKUP_DATABASE_URL && nonEmpty.BACKUP_DATABASE_URL_FILE) problems.push('BACKUP_DATABASE_URL: set either the value or the _FILE, not both');
  const input = {
    ...nonEmpty,
    BACKUP_ENCRYPTION_KEY: read('BACKUP_ENCRYPTION_KEY'),
    BACKUP_DATABASE_URL: read('BACKUP_DATABASE_URL') ?? nonEmpty.BACKUP_DATABASE_URL ?? nonEmpty.MIGRATION_DATABASE_URL,
  };
  const result = BackupEnvSchema.safeParse(input);
  if (!result.success) {
    for (const issue of result.error.issues) {
      const name = String(issue.path[0] ?? '');
      const what =
        issue.code === 'invalid_type'
          ? 'is required'
          : issue.message === 'argv'
            ? 'must be a JSON array of strings starting with an absolute program path'
            : issue.message === 'length'
              ? 'must decode to exactly 32 bytes'
              : 'is invalid';
      problems.push(`${name === 'BACKUP_ENCRYPTION_KEY' ? 'BACKUP_ENCRYPTION_KEY_FILE' : name}: ${what}`);
    }
  }
  if (problems.length > 0 || !result.success) throw new BackupConfigError(`Invalid backup configuration:\n${problems.map((p) => `  - ${p}`).join('\n')}`);
  const c = result.data;
  return Object.freeze({
    dir: c.BACKUP_DIR,
    databaseUrl: c.BACKUP_DATABASE_URL,
    key: c.BACKUP_ENCRYPTION_KEY,
    retentionDays: c.BACKUP_RETENTION_DAYS,
    freezeGraceSeconds: c.BACKUP_FREEZE_GRACE_SECONDS,
    pgDump: c.PG_DUMP_COMMAND,
    pgRestore: c.PG_RESTORE_COMMAND,
  });
}

/** libpq variables for pg_dump / pg_restore: the password never appears in argv. */
export function libpqEnv(databaseUrl: string): Record<string, string> {
  const url = new URL(databaseUrl);
  const env: Record<string, string> = {
    PGHOST: url.hostname.replace(/^\[|\]$/g, ''),
    PGPORT: url.port || '5432',
    PGUSER: decodeURIComponent(url.username),
    PGPASSWORD: decodeURIComponent(url.password),
    PGDATABASE: decodeURIComponent(url.pathname.replace(/^\//, '')),
    PGCONNECT_TIMEOUT: '15',
  };
  const sslmode = url.searchParams.get('sslmode');
  if (sslmode && /^[a-z-]+$/.test(sslmode)) env.PGSSLMODE = sslmode;
  return env;
}
