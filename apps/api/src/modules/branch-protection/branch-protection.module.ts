import { Module } from '@nestjs/common';
import { GitModule } from '../git/git.module.js';
import { BranchProtectionService } from './branch-protection.service.js';

/**
 * Branch protection rules (ADR-043). Below repositories, transport, ref
 * updates and pull requests: all of them ask it, it asks none of them.
 */
@Module({
  imports: [GitModule],
  providers: [BranchProtectionService],
  exports: [BranchProtectionService],
})
export class BranchProtectionModule {}
