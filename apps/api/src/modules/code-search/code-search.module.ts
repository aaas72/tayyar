import { Module } from '@nestjs/common';
import { GitModule } from '../git/git.module.js';
import { RbacModule } from '../rbac/rbac.module.js';
import { RepositoriesModule } from '../repositories/repositories.module.js';
import { CodeSearchCoreModule } from './code-search-core.module.js';
import { CodeSearchAdminService } from './code-search-admin.service.js';
import { CodeSearchAdminController, CodeSearchController, RepoSearchController } from './code-search.controller.js';
import { CodeSearchService } from './code-search.service.js';
import { RepoPathsService } from './repo-paths.service.js';

/** Code search and go to file (Phase 17, ADR-068): the HTTP side over the index of CodeSearchCoreModule. */
@Module({
  imports: [RbacModule, GitModule, RepositoriesModule, CodeSearchCoreModule],
  controllers: [CodeSearchController, RepoSearchController, CodeSearchAdminController],
  providers: [CodeSearchService, CodeSearchAdminService, RepoPathsService],
})
export class CodeSearchModule {}
