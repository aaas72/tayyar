/**
 * ADR-054: e2e tests run against their own database (`<POSTGRES_DB>_test`,
 * or E2E_DATABASE), never the development database the web UI shows. The
 * connection URLs from .env are rewritten to point at it.
 */
export const DB_URL_VARS = ['DATABASE_URL', 'MIGRATION_DATABASE_URL', 'BACKUP_DATABASE_URL'] as const;

const dbName = (url: string) => decodeURIComponent(new URL(url).pathname.slice(1));

export function testDatabaseName(env: NodeJS.ProcessEnv = process.env): string {
  if (!env.DATABASE_URL) throw new Error('DATABASE_URL is not set');
  // Remembered on the first rewrite: workers inherit already rewritten URLs.
  const dev = (env.E2E_DEV_DATABASE ??= dbName(env.DATABASE_URL));
  const name = env.E2E_DATABASE ?? `${env.POSTGRES_DB ?? dev}_test`;
  if (!/^[a-z_][a-z0-9_]{0,62}$/.test(name)) throw new Error(`E2E_DATABASE: not a plain database name: ${name}`);
  if (name === dev || name === env.POSTGRES_DB) throw new Error(`E2E_DATABASE: ${name} is the development database; e2e tests must not touch it (ADR-054)`);
  return name;
}

/** Rewrites the database URL variables that are set to the test database. */
export function pointAtTestDatabase(env: NodeJS.ProcessEnv = process.env): string {
  const name = testDatabaseName(env);
  for (const key of DB_URL_VARS) {
    const value = env[key];
    if (!value) continue;
    const u = new URL(value);
    u.pathname = `/${name}`;
    env[key] = u.toString();
  }
  return name;
}
