// Once per e2e run: drop the test database and create it again (ADR-071;
// prepared like infrastructure/docker/postgres/init/01-roles.sql prepares the
// main one), then apply the migrations to it as tayyar_migrator (ADR-054). Every
// run starts from the same empty state: test users never pile up. No shell:
// every process gets an argument array.
import { spawnSync } from 'node:child_process';
import { resolve } from 'node:path';
import { loadRootEnv } from '../src/core/config/load-env.js';
import { dockerBinary, pgContainer } from './helpers/pg-docker.js';
import { pointAtTestDatabase } from './helpers/test-database.js';

function superSql(db: string, sql: string): string {
  const r = spawnSync(dockerBinary(), ['exec', pgContainer(), 'psql', '-U', process.env.POSTGRES_USER ?? 'tayyar', '-d', db, '-v', 'ON_ERROR_STOP=1', '-qAt', '-c', sql], { encoding: 'utf8' });
  if (r.status !== 0) throw new Error(`psql failed: ${r.stderr}`);
  return r.stdout.trim();
}

export default function setup(): void {
  loadRootEnv();
  // testDatabaseName() already refuses the development database; dropping also needs the _test suffix
  const name = pointAtTestDatabase();
  // the root config and both projects (extends: true) run this file, all before any test: reset once
  if (process.env.E2E_DATABASE_RESET === name) return;
  process.env.E2E_DATABASE_RESET = name;
  if (!name.endsWith('_test')) throw new Error(`e2e: refusing to drop ${name}: the test database name must end in _test (ADR-071)`);
  superSql('postgres', `DROP DATABASE IF EXISTS "${name}" WITH (FORCE)`);
  superSql('postgres', `CREATE DATABASE "${name}" OWNER tayyar_migrator`);
  superSql(
    name,
    [
      `REVOKE ALL ON DATABASE "${name}" FROM PUBLIC`,
      `GRANT CONNECT ON DATABASE "${name}" TO tayyar_app`,
      'REVOKE CREATE ON SCHEMA public FROM PUBLIC',
      'ALTER SCHEMA public OWNER TO tayyar_migrator',
      'GRANT USAGE ON SCHEMA public TO tayyar_app',
      // Default privileges are per database: repeat them here.
      'ALTER DEFAULT PRIVILEGES FOR ROLE tayyar_migrator GRANT USAGE ON SCHEMAS TO tayyar_app',
      'ALTER DEFAULT PRIVILEGES FOR ROLE tayyar_migrator GRANT SELECT, INSERT, UPDATE, DELETE ON TABLES TO tayyar_app',
      'ALTER DEFAULT PRIVILEGES FOR ROLE tayyar_migrator GRANT USAGE, SELECT ON SEQUENCES TO tayyar_app',
    ].join('; '),
  );
  console.log(`e2e: database ${name} created afresh`);
  const prisma = resolve(import.meta.dirname, '../node_modules/.bin/prisma');
  const r = spawnSync(prisma, ['migrate', 'deploy'], { cwd: resolve(import.meta.dirname, '..'), env: { ...process.env, CHECKPOINT_DISABLE: '1' }, encoding: 'utf8' });
  if (r.status !== 0) throw new Error(`prisma migrate deploy (${name}) failed:\n${r.stdout}\n${r.stderr}`);
}
