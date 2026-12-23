import { Module } from '@nestjs/common';
import { GitModule } from '../git/git.module.js';
import { RbacModule } from '../rbac/rbac.module.js';
import { RepositoriesModule } from '../repositories/repositories.module.js';
import { ReleaseNotesService } from './release-notes.service.js';
import { ReleasesController } from './releases.controller.js';
import { ReleasesService } from './releases.service.js';
import { TagsController } from './tags.controller.js';
import { TagsService } from './tags.service.js';

/** Tags, releases and release notes (Phase 8, ADR-044; SYSTEM_ARCHITECTURE ReleaseModule). */
@Module({
  imports: [RbacModule, GitModule, RepositoriesModule],
  controllers: [TagsController, ReleasesController],
  providers: [TagsService, ReleasesService, ReleaseNotesService],
})
export class ReleasesModule {}
