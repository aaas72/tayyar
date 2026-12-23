import { Module } from '@nestjs/common';
import { BranchProtectionModule } from '../branch-protection/branch-protection.module.js';
import { GitModule } from '../git/git.module.js';
import { RbacModule } from '../rbac/rbac.module.js';
import { RefUpdatesModule } from '../ref-updates/ref-updates.module.js';
import { AdminReposController } from './admin-repos.controller.js';
import { ArchiveCacheJob } from './archive-cache.job.js';
import { ArchiveController } from './archive.controller.js';
import { ArchiveService } from './archive.service.js';
import { BranchProtectionController } from './branch-protection.controller.js';
import { BranchesController } from './branches.controller.js';
import { BranchesService } from './branches.service.js';
import { HistoryController } from './history.controller.js';
import { HistoryService } from './history.service.js';
import { NamespaceResolver } from './namespace.resolver.js';
import { NamespacesController } from './namespaces.controller.js';
import { RepoTemplatesController } from './repo-templates.controller.js';
import { RepositoriesController } from './repositories.controller.js';
import { RepositoriesService } from './repositories.service.js';
import { RepositoryContentController } from './repository-content.controller.js';
import { RepositoryContentService } from './repository-content.service.js';
import { CodeSearchCoreModule } from '../code-search/code-search-core.module.js';
import { DependencyScanCoreModule } from '../security-alerts/dependency-scan-core.module.js';
import { RepositoryLifecycleService } from './repository-lifecycle.service.js';
import { InsightsController } from './insights.controller.js';
import { InsightsService } from './insights.service.js';
import { RepositoryResolver } from './repository.resolver.js';
import { RepositoryTrashJob } from './repository-trash.job.js';

/** Repository metadata and collaborators (Phase 3); lifecycle, storage and browsing (Phase 4); branches and history (Phase 5); branch protection rules (Phase 7); archive downloads (Phase 8); templates (Phase 14); languages and contributors (ADR-079). */
@Module({
  imports: [RbacModule, GitModule, RefUpdatesModule, BranchProtectionModule, CodeSearchCoreModule, DependencyScanCoreModule],
  controllers: [
    RepositoriesController,
    RepoTemplatesController,
    RepositoryContentController,
    BranchesController,
    BranchProtectionController,
    HistoryController,
    InsightsController,
    NamespacesController,
    AdminReposController,
    ArchiveController,
  ],
  providers: [
    RepositoryResolver,
    NamespaceResolver,
    RepositoriesService,
    RepositoryLifecycleService,
    RepositoryContentService,
    BranchesService,
    HistoryService,
    InsightsService,
    RepositoryTrashJob,
    ArchiveService,
    ArchiveCacheJob,
  ],
  exports: [RepositoryResolver, NamespaceResolver],
})
export class RepositoriesModule {}
