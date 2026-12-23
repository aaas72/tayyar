// Runs in every e2e worker before the test file: .env is loaded and the
// database URLs are moved to the test database (ADR-054). Variables already
// set win over .env, so the rewritten URLs stick when helpers load .env again.
import { loadRootEnv } from '../src/core/config/load-env.js';
import { pointAtTestDatabase } from './helpers/test-database.js';

loadRootEnv();
pointAtTestDatabase();
