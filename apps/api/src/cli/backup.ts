/**
 * Consistent, encrypted backup (ADR-050 §2–5). Schedule it on the server
 * (cron / systemd timer); there is no HTTP route.
 *
 *   pnpm backup                                (development)
 *   docker compose exec api node dist/cli/backup.js
 *
 * Needs BACKUP_DIR and BACKUP_ENCRYPTION_KEY_FILE (see .env.example). Git
 * writes get 503 during the short write freeze. Exit code 0 on success.
 */
import { BackupConfigError } from '../modules/maintenance/backup-config.js';
import { runBackup } from '../modules/maintenance/backup.js';
import { EnvValidationError } from '../core/config/env.js';
import { maintenanceContext } from './maintenance-context.js';

export async function main(out: (line: string) => void): Promise<number> {
  let ctx;
  try {
    ctx = await maintenanceContext();
  } catch (error) {
    if (error instanceof BackupConfigError || error instanceof EnvValidationError) {
      out(`backup: ${error.message}`);
      return 2;
    }
    throw error;
  }
  try {
    const { dir } = await runBackup({ ...ctx, log: (line) => out(`backup: ${line}`) });
    out(`backup: written to ${dir}`);
    return 0;
  } catch (error) {
    out(`backup: FAILED: ${(error as Error).message}`);
    return 1;
  } finally {
    await ctx.close();
  }
}

if (import.meta.url === `file://${process.argv[1]}`) {
  process.exitCode = await main((line) => process.stdout.write(`${line}\n`));
}
