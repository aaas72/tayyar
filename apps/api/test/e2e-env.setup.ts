// Runs in every e2e worker before the test file: .env is loaded and the
// database URLs are moved to the test database (ADR-054). Variables already
// set win over .env, so the rewritten URLs stick when helpers load .env again.
import { loadRootEnv } from '../src/core/config/load-env.js';
import { pointAtTestDatabase } from './helpers/test-database.js';

loadRootEnv();
pointAtTestDatabase();
// The e2e tests assert the Turkish output for accounts without a language
// (the reference dictionary); the English default (ADR-085) has its own tests.
process.env.TAYYAR_DEFAULT_LOCALE = 'tr';
