import { Module } from '@nestjs/common';
import { AccessService } from './access.service.js';
import { MembershipService } from './membership.service.js';
import { PermissionGuard } from './permission.guard.js';
import { RepositoryReaders } from './repository-readers.js';

/**
 * Roles, permissions and memberships (SYSTEM_ARCHITECTURE §5.2, Phase 3).
 * Owns project_members and repository_members; never reads projects or
 * repositories itself: their modules provide the resolvers.
 */
@Module({
  providers: [AccessService, MembershipService, PermissionGuard, RepositoryReaders],
  exports: [AccessService, MembershipService, PermissionGuard, RepositoryReaders],
})
export class RbacModule {}
