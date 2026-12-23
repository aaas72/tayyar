import { Module } from '@nestjs/common';
import { GitModule } from '../git/git.module.js';
import { CodeIndexJobs } from './code-index.jobs.js';
import { CodeIndexer } from './code-indexer.js';
import { CodeSearchTrigger } from './code-search.trigger.js';

/**
 * The code search index (ADR-068 §2–3). Below ref updates and repository
 * lifecycle, like the Pages and CI triggers: depends only on Git and the
 * database. The search itself (HTTP) is CodeSearchModule.
 */
@Module({
  imports: [GitModule],
  providers: [CodeSearchTrigger, CodeIndexer, CodeIndexJobs],
  exports: [CodeSearchTrigger, CodeIndexJobs],
})
export class CodeSearchCoreModule {}
