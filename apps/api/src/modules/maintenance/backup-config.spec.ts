import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { BackupConfigError, libpqEnv, loadBackupConfig } from './backup-config.js';

describe('backup configuration (ADR-050)', () => {
  let dir: string;
  let keyFile: string;
  const URL = 'postgresql://tayyar_migrator:p%40ss%2Fw0rd@db.internal:5433/tayyar?sslmode=require';
  beforeAll(() => {
    dir = mkdtempSync(join(tmpdir(), 'tayyar-bcfg-'));
    keyFile = join(dir, 'key');
    writeFileSync(keyFile, `${Buffer.alloc(32, 3).toString('base64')}\n`);
  });
  afterAll(() => rmSync(dir, { recursive: true, force: true }));
  const base = () => ({ BACKUP_DIR: '/var/backups/tayyar', BACKUP_ENCRYPTION_KEY_FILE: keyFile, MIGRATION_DATABASE_URL: URL });

  it('defaults, the key from its file, the migrator URL as fallback', () => {
    const c = loadBackupConfig(base());
    expect(c).toMatchObject({ dir: '/var/backups/tayyar', databaseUrl: URL, retentionDays: 90, freezeGraceSeconds: 5, pgDump: ['/usr/bin/pg_dump'], pgRestore: ['/usr/bin/pg_restore'] });
    expect(c.key.equals(Buffer.alloc(32, 3))).toBe(true);
  });

  it('commands are JSON argv arrays with an absolute program', () => {
    const c = loadBackupConfig({ ...base(), PG_DUMP_COMMAND: '["/usr/local/bin/docker","exec","-i","pg","pg_dump"]' });
    expect(c.pgDump).toEqual(['/usr/local/bin/docker', 'exec', '-i', 'pg', 'pg_dump']);
    for (const bad of ['pg_dump', '["pg_dump"]', '[]', '"/usr/bin/pg_dump"', '["/usr/bin/pg_dump","a\\nb"]']) {
      expect(() => loadBackupConfig({ ...base(), PG_DUMP_COMMAND: bad })).toThrow(/PG_DUMP_COMMAND: must be a JSON array/);
    }
  });

  it('the key only from a file, 32 bytes; problems name variables, never values', () => {
    const short = join(dir, 'short');
    writeFileSync(short, Buffer.alloc(16).toString('base64'));
    const msg = (env: Record<string, string>) => {
      try {
        loadBackupConfig(env);
      } catch (e) {
        expect(e).toBeInstanceOf(BackupConfigError);
        return (e as Error).message;
      }
      throw new Error('expected an error');
    };
    expect(msg({ ...base(), BACKUP_ENCRYPTION_KEY: Buffer.alloc(32, 1).toString('base64') })).toMatch(/BACKUP_ENCRYPTION_KEY: not allowed, use BACKUP_ENCRYPTION_KEY_FILE/);
    expect(msg({ ...base(), BACKUP_ENCRYPTION_KEY_FILE: short })).toMatch(/BACKUP_ENCRYPTION_KEY_FILE: must decode to exactly 32 bytes/);
    expect(msg({ ...base(), BACKUP_ENCRYPTION_KEY_FILE: join(dir, 'nope') })).toMatch(/BACKUP_ENCRYPTION_KEY_FILE: file cannot be read/);
    const all = msg({ BACKUP_DIR: 'relative', BACKUP_RETENTION_DAYS: '7' });
    expect(all).toMatch(/BACKUP_DIR: is invalid/);
    expect(all).toMatch(/BACKUP_RETENTION_DAYS: is invalid/);
    expect(all).toMatch(/BACKUP_DATABASE_URL: is required/);
    expect(msg({ ...base(), MIGRATION_DATABASE_URL: 'mysql://u:hunter2@x/y' })).not.toContain('hunter2');
  });

  it('libpq variables carry the connection, decoded', () => {
    expect(libpqEnv(URL)).toEqual({ PGHOST: 'db.internal', PGPORT: '5433', PGUSER: 'tayyar_migrator', PGPASSWORD: 'p@ss/w0rd', PGDATABASE: 'tayyar', PGCONNECT_TIMEOUT: '15', PGSSLMODE: 'require' });
  });
});
