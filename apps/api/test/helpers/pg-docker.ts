import { existsSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';

/**
 * pg_dump / pg_restore for tests: run inside the compose PostgreSQL
 * container (same major version as the server), as `docker exec`, with the
 * connection passed through libpq variables (ADR-050 §8). The container is
 * E2E_PG_CONTAINER or the compose default name.
 */
export function dockerBinary(): string {
  const found = ['/usr/bin/docker', '/usr/local/bin/docker', join(homedir(), '.docker/bin/docker'), '/opt/homebrew/bin/docker'].find((p) => existsSync(p));
  if (!found) throw new Error('docker binary not found');
  return found;
}

export function pgContainer(): string {
  return process.env.E2E_PG_CONTAINER ?? 'tayyar-postgres-1';
}

/** Inside the container: unix socket (no PGHOST/PGPORT), user, password and database from the environment. */
export function pgToolCommand(tool: 'pg_dump' | 'pg_restore' | 'psql'): string[] {
  return [dockerBinary(), 'exec', '-i', '-e', 'PGUSER', '-e', 'PGPASSWORD', '-e', 'PGDATABASE', pgContainer(), tool];
}
