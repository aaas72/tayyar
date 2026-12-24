import { Module } from '@nestjs/common';
import { GitModule } from '../git/git.module.js';
import { RbacModule } from '../rbac/rbac.module.js';
import { RepositoriesModule } from '../repositories/repositories.module.js';
import { DeployConnectController, DeployTargetsController } from './deploy.controller.js';
import { DeployService } from './deploy.service.js';

/** "Connect a server" (ADR-082): deploy targets, their one-time install codes and tokens. */
@Module({
  imports: [RbacModule, GitModule, RepositoriesModule],
  controllers: [DeployTargetsController, DeployConnectController],
  providers: [DeployService],
  exports: [DeployService],
})
export class DeployModule {}
