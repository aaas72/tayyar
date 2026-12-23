import { existsSync } from 'node:fs';
import { resolve } from 'node:path';

/**
 * Loads the monorepo root `.env` into `process.env` (variables already set in
 * the environment win). Missing file is fine: in CI/production the variables
 * come from the environment. Validation happens in `loadConfig` (env.ts).
 */
export function loadRootEnv(): void {
  const envPath = resolve(import.meta.dirname, '../../../../../.env');
  if (existsSync(envPath)) {
    process.loadEnvFile(envPath);
  }
}
