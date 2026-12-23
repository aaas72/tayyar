import { PrismaPg } from '@prisma/adapter-pg';
import { loadConfig, type AppConfig } from '../core/config/env.js';
import { loadRootEnv } from '../core/config/load-env.js';
import { PrismaClient } from '../generated/prisma/client.js';
import { GitRunner } from '../modules/git/git-runner.js';
import { RepoStorage } from '../modules/git/repo-storage.js';
import { loadBackupConfig, type BackupConfig } from '../modules/maintenance/backup-config.js';

export interface MaintenanceContext {
  config: AppConfig;
  backup: BackupConfig;
  /** schema owner connection (BACKUP_DATABASE_URL) */
  prisma: PrismaClient;
  runner: GitRunner;
  storage: RepoStorage;
  close(): Promise<void>;
}

/** Shared set-up of the backup, restore and reconcile commands (ADR-050). */
export async function maintenanceContext(databaseUrl?: string): Promise<MaintenanceContext> {
  loadRootEnv();
  const config = loadConfig();
  const backup = loadBackupConfig();
  const prisma = new PrismaClient({ adapter: new PrismaPg({ connectionString: databaseUrl ?? backup.databaseUrl }) });
  const runner = new GitRunner(config);
  await runner.onModuleInit();
  const storage = new RepoStorage(config, runner);
  await storage.onModuleInit();
  return { config, backup, prisma, runner, storage, close: () => prisma.$disconnect() };
}
