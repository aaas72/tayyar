/**
 * Restore a backup into an EMPTY database and EMPTY Git storage (ADR-050 §6).
 *
 *   node dist/cli/restore.js <backup directory | name under BACKUP_DIR>
 *
 * Stop the API first. The target database is BACKUP_DATABASE_URL (schema
 * owner), the storage GIT_STORAGE_ROOT. See docs/operations/RUNBOOK.md.
 */
import { isAbsolute, join } from 'node:path';
import { EnvValidationError } from '../core/config/env.js';
import { BackupConfigError } from '../modules/maintenance/backup-config.js';
import { BackupCryptoError } from '../modules/maintenance/backup-crypto.js';
import { BACKUP_DIR_NAME } from '../modules/maintenance/backup.js';
import { RestoreRefused, runRestore } from '../modules/maintenance/restore.js';
import { maintenanceContext } from './maintenance-context.js';

export async function main(argv: string[], out: (line: string) => void): Promise<number> {
  const [target, ...rest] = argv;
  if (!target || rest.length > 0 || (!isAbsolute(target) && !BACKUP_DIR_NAME.test(target))) {
    out('usage: restore <absolute backup directory | backup name under BACKUP_DIR>');
    return 2;
  }
  let ctx;
  try {
    ctx = await maintenanceContext();
  } catch (error) {
    if (error instanceof BackupConfigError || error instanceof EnvValidationError) {
      out(`restore: ${error.message}`);
      return 2;
    }
    throw error;
  }
  try {
    const dir = isAbsolute(target) ? target : join(ctx.backup.dir, target);
    const result = await runRestore({ ...ctx, log: (line) => out(`restore: ${line}`) }, dir);
    out(`restore: done; reconcile ${result.reconcile.clean ? 'clean' : 'found differences (see the admin panel / maintenance_runs)'}`);
    return 0;
  } catch (error) {
    const refused = error instanceof RestoreRefused || error instanceof BackupCryptoError;
    out(`restore: ${refused ? 'REFUSED' : 'FAILED'}: ${(error as Error).message}`);
    return 1;
  } finally {
    await ctx.close();
  }
}

if (import.meta.url === `file://${process.argv[1]}`) {
  process.exitCode = await main(process.argv.slice(2), (line) => process.stdout.write(`${line}\n`));
}
