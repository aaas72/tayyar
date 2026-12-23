/**
 * Imports an OSV archive on the server (ADR-074 §2), for installations
 * without internet access or a browser upload:
 *
 *   node dist/cli/advisories-import.js <npm|PyPI> <all.zip>
 *
 * The same import as the administration page: one transaction, the old data
 * stays when the archive is refused; afterwards every repository is matched
 * again. Background jobs are not started. Exit code 1 when refused.
 */
import { existsSync, statSync } from 'node:fs';
import { resolve } from 'node:path';
import { NestFactory } from '@nestjs/core';
import { ECOSYSTEMS, type Ecosystem } from '@tayyar/shared';
import { AppModule } from '../app.module.js';
import { EnvValidationError, loadConfig } from '../core/config/env.js';
import { loadRootEnv } from '../core/config/load-env.js';
import { AdvisoryImportError } from '../modules/security-alerts/advisory-importer.js';
import { AdvisorySyncService } from '../modules/security-alerts/advisory-sync.service.js';

export async function main(argv: string[], out: (line: string) => void): Promise<number> {
  const [ecosystem, file] = argv;
  if (argv.length !== 2 || !(ECOSYSTEMS as readonly string[]).includes(ecosystem ?? '') || !file) {
    out(`usage: advisories:import <${ECOSYSTEMS.join('|')}> <all.zip>`);
    return 2;
  }
  // pnpm runs the script in apps/api; a relative path is meant from where it was typed
  const path = resolve(process.env.INIT_CWD ?? process.cwd(), file);
  if (!existsSync(path) || !statSync(path).isFile()) {
    out(`advisories:import: file not found: ${file}`);
    return 2;
  }
  loadRootEnv();
  // a command, not a server: no intervals, no download
  process.env.SCHEDULER_ENABLED = 'false';
  try {
    loadConfig();
  } catch (error) {
    if (error instanceof EnvValidationError) {
      out(`advisories:import: ${error.message}`);
      return 2;
    }
    throw error;
  }
  const app = await NestFactory.createApplicationContext(AppModule, { logger: ['error', 'warn'] });
  try {
    const result = await app.get(AdvisorySyncService).importAndMatch(ecosystem as Ecosystem, path, { source: 'cli', actor: { type: 'SYSTEM' }, userId: null });
    out(`advisories:import: ${ecosystem}: ${result.advisories} advisories, ${result.repositories} repositories matched again`);
    return 0;
  } catch (error) {
    out(`advisories:import: REFUSED: ${error instanceof AdvisoryImportError ? error.message : (error as Error).name}`);
    return 1;
  } finally {
    await app.close();
  }
}

if (import.meta.url === `file://${process.argv[1]}`) {
  process.exitCode = await main(process.argv.slice(2), (line) => process.stdout.write(`${line}\n`));
}
