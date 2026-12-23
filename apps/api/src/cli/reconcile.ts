/**
 * Reconcile database and Git storage (ADR-050 §7). Also runs weekly inside
 * the API and from the admin panel (report only); this is the command-line
 * form, the only one that repairs (--apply: stray directories to trash/,
 * lost PR heads from refs/pull). Exit code 3 when differences were found.
 *
 *   node dist/cli/reconcile.js [--apply]
 */
import { EnvValidationError } from '../core/config/env.js';
import { BackupConfigError } from '../modules/maintenance/backup-config.js';
import { finishReconcileRun, ReconcileBusyError, reconcileSummary, startReconcileRun } from '../modules/maintenance/reconcile.js';
import { maintenanceContext } from './maintenance-context.js';

export async function main(argv: string[], out: (line: string) => void): Promise<number> {
  if (argv.some((a) => a !== '--apply')) {
    out('usage: reconcile [--apply]');
    return 2;
  }
  const apply = argv.includes('--apply');
  let ctx;
  try {
    ctx = await maintenanceContext();
  } catch (error) {
    if (error instanceof BackupConfigError || error instanceof EnvValidationError) {
      out(`reconcile: ${error.message}`);
      return 2;
    }
    throw error;
  }
  try {
    const runId = await startReconcileRun(ctx.prisma, { type: 'SYSTEM' }, null, { apply });
    const report = await finishReconcileRun({ ...ctx, apply }, runId);
    out(JSON.stringify(reconcileSummary(report), null, 2));
    return report.clean ? 0 : 3;
  } catch (error) {
    out(`reconcile: ${error instanceof ReconcileBusyError ? 'REFUSED' : 'FAILED'}: ${(error as Error).message}`);
    return 1;
  } finally {
    await ctx.close();
  }
}

if (import.meta.url === `file://${process.argv[1]}`) {
  process.exitCode = await main(process.argv.slice(2), (line) => process.stdout.write(`${line}\n`));
}
