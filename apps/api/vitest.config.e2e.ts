import { configDefaults, defineConfig } from 'vitest/config';

/**
 * Files whose state is global run alone, after every other file: CI job
 * leases, every file that runs the e-mail sender (it claims every due row of
 * the shared outbox, so rows queued by files running beside it are sent by the
 * wrong file under load)
 * and repository maintenance (its runs and alert).
 */
const SERIAL = '**/*.serial.e2e-spec.ts';

export default defineConfig({
  resolve: { tsconfigPaths: true },
  test: {
    globals: true,
    // Real git, real PostgreSQL and real child processes: 5 s (the default) was too short
    // for files with several pushes when the machine is busy; a hung test still fails.
    // Setup hooks (app + repositories) get the same room for the same reason.
    testTimeout: 20_000,
    hookTimeout: 20_000,
    root: './',
    // ADR-054: a separate test database, created and migrated before the run.
    globalSetup: ['./test/e2e-global.setup.ts'],
    setupFiles: ['./test/e2e-env.setup.ts'],
    projects: [
      { extends: true, test: { name: 'e2e', include: ['**/*.e2e-spec.ts'], exclude: [...configDefaults.exclude, SERIAL], sequence: { groupOrder: 0 } } },
      { extends: true, test: { name: 'e2e-serial', include: [SERIAL], fileParallelism: false, sequence: { groupOrder: 1 } } },
    ],
  },
});
