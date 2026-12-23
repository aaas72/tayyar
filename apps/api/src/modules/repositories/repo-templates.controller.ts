import { Controller, Get } from '@nestjs/common';
import type { RepoTemplate } from '@tayyar/shared';
import { AllowPat, CurrentAuth, type AuthContext } from '../auth/auth.decorators.js';
import { NoResourcePermission } from '../rbac/permission.guard.js';
import { RepositoriesService } from './repositories.service.js';

/** ADR-065 §6: the templates offered on the new repository form. */
@Controller('v1/repo-templates')
export class RepoTemplatesController {
  constructor(private readonly repos: RepositoriesService) {}

  @Get()
  @AllowPat('api:read')
  @NoResourcePermission('lists only the templates the caller may use (usableTemplates)')
  list(@CurrentAuth() auth: AuthContext): Promise<RepoTemplate[]> {
    return this.repos.templates(auth);
  }
}
