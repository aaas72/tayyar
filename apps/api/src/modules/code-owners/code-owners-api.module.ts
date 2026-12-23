import { Module } from '@nestjs/common';
import { GitModule } from '../git/git.module.js';
import { RbacModule } from '../rbac/rbac.module.js';
import { RepositoriesModule } from '../repositories/repositories.module.js';
import { CodeOwnersController } from './code-owners.controller.js';
import { CodeOwnersModule } from './code-owners.module.js';

/**
 * The CODEOWNERS check endpoint. Separate from CodeOwnersModule, which
 * RefUpdates imports: RepositoriesModule depends on RefUpdates, so the
 * resolver cannot be pulled into the lower module.
 */
@Module({
  imports: [RbacModule, GitModule, RepositoriesModule, CodeOwnersModule],
  controllers: [CodeOwnersController],
})
export class CodeOwnersApiModule {}
