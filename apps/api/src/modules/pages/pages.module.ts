import { Module } from '@nestjs/common';
import { GitModule } from '../git/git.module.js';
import { RbacModule } from '../rbac/rbac.module.js';
import { RepositoriesModule } from '../repositories/repositories.module.js';
import { PagesCoreModule } from './pages-core.module.js';
import { PagesAccessService } from './pages-access.service.js';
import { PagesAuthController } from './pages-auth.controller.js';
import { PagesSiteController } from './pages-site.controller.js';
import { AdminPagesController, PagesController } from './pages.controller.js';
import { PagesService } from './pages.service.js';

/** Pages over HTTP (ADR-066): settings, the admin stop, the login hand-off and the sites themselves. */
@Module({
  imports: [RbacModule, GitModule, RepositoriesModule, PagesCoreModule],
  controllers: [PagesController, AdminPagesController, PagesAuthController, PagesSiteController],
  providers: [PagesService, PagesAccessService],
  exports: [PagesService],
})
export class PagesModule {}
