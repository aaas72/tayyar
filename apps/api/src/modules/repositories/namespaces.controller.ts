import { Controller, Get } from '@nestjs/common';
import type { CreatableNamespace } from '@tayyar/shared';
import { AllowPat, CurrentAuth, type AuthContext } from '../auth/auth.decorators.js';
import { NoResourcePermission } from '../rbac/permission.guard.js';
import { RepositoriesService } from './repositories.service.js';

@Controller('v1/namespaces')
export class NamespacesController {
  constructor(private readonly repos: RepositoriesService) {}

  /** Where the caller may create repositories (repository.create). */
  @Get('creatable')
  @AllowPat('api:read')
  @NoResourcePermission("lists the caller's own namespace and projects they maintain")
  creatable(@CurrentAuth() auth: AuthContext): Promise<CreatableNamespace[]> {
    return this.repos.creatableNamespaces(auth);
  }
}
