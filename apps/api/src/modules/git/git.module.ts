import { Module } from '@nestjs/common';
import { APP_FILTER } from '@nestjs/core';
import { GitHttpErrorFilter } from './git-http-error.filter.js';
import { GitInputValidator } from './git-input-validator.js';
import { GitReader } from './git-reader.js';
import { GitRunner } from './git-runner.js';
import { GitWriter } from './git-writer.js';
import { RepoStorage } from './repo-storage.js';
import { WriteGate } from './write-gate.js';

/**
 * The single entry point to native Git (SYSTEM_ARCHITECTURE §5.2): pure
 * infrastructure, knows nothing about users or permissions. Phase 4: reads
 * and the initial commit; transport and other writes arrive in Phase 5.
 */
@Module({
  providers: [GitRunner, RepoStorage, GitInputValidator, GitReader, GitWriter, WriteGate, { provide: APP_FILTER, useClass: GitHttpErrorFilter }],
  exports: [GitRunner, RepoStorage, GitInputValidator, GitReader, GitWriter, WriteGate],
})
export class GitModule {}
