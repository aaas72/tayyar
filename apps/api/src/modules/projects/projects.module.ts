import { Module } from '@nestjs/common';
import { RbacModule } from '../rbac/rbac.module.js';
import { ProjectResolver } from './project.resolver.js';
import { ProjectsController } from './projects.controller.js';
import { ProjectsService } from './projects.service.js';

/** Team projects (Phase 3: create, list, members; Phase 4: settings, delete). */
@Module({
  imports: [RbacModule],
  controllers: [ProjectsController],
  providers: [ProjectResolver, ProjectsService],
  exports: [ProjectResolver],
})
export class ProjectsModule {}
