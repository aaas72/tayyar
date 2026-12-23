import { Module } from '@nestjs/common';
import { GitModule } from '../git/git.module.js';
import { PagesBuildJobs } from './pages-build.jobs.js';
import { PagesBuilder } from './pages-builder.js';
import { PagesCiService } from './pages-ci.service.js';
import { PagesDeployService } from './pages-deploy.service.js';
import { PagesStorage } from './pages-storage.js';
import { PagesTriggerService } from './pages-trigger.service.js';

/**
 * Pages builds and what goes live (ADR-066 §6). Below ref updates, pull
 * requests and CI, like the CI trigger: depends only on Git, the database
 * and the disk. The HTTP side (settings, serving, login) is PagesModule.
 */
@Module({
  imports: [GitModule],
  providers: [PagesStorage, PagesBuilder, PagesDeployService, PagesTriggerService, PagesBuildJobs, PagesCiService],
  exports: [PagesStorage, PagesBuilder, PagesDeployService, PagesTriggerService, PagesBuildJobs, PagesCiService],
})
export class PagesCoreModule {}
