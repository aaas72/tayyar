import { Module } from '@nestjs/common';
import { AuthModule } from '../auth/auth.module.js';
import { BranchProtectionModule } from '../branch-protection/branch-protection.module.js';
import { GitModule } from '../git/git.module.js';
import { RbacModule } from '../rbac/rbac.module.js';
import { RefUpdatesModule } from '../ref-updates/ref-updates.module.js';
import { RepositoriesModule } from '../repositories/repositories.module.js';
import { SecretScanModule } from '../secret-scan/secret-scan.module.js';
import { GitAccessService } from './git-access.service.js';
import { GitHttpController } from './git-http.controller.js';
import { HookContextService } from './hook-context.service.js';
import { HookInstaller } from './hook-installer.js';
import { PushPolicyService } from './push-policy.service.js';
import { SshGatewayService } from './ssh-gateway.service.js';
import { UsersModule } from '../users/users.module.js';

/**
 * Git clients (SYSTEM_ARCHITECTURE §5.2): Smart HTTP on the public
 * listener; hooks and git-ssh on the internal one (ADR-027).
 */
import { DeployModule } from '../deploy/deploy.module.js';

@Module({
  imports: [AuthModule, RbacModule, DeployModule, GitModule, RepositoriesModule, UsersModule, RefUpdatesModule, BranchProtectionModule, SecretScanModule],
  controllers: [GitHttpController],
  providers: [GitAccessService, HookContextService, HookInstaller, PushPolicyService, SshGatewayService],
  exports: [GitAccessService, HookContextService, PushPolicyService, SshGatewayService],
})
export class GitTransportModule {}
