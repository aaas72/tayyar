import { Module } from '@nestjs/common';
import { GitModule } from '../git/git.module.js';
import { SecretScanService } from './secret-scan.service.js';

/** Secret scanning of pushes (ADR-064); asked by the pre-receive decision. */
@Module({
  imports: [GitModule],
  providers: [SecretScanService],
  exports: [SecretScanService],
})
export class SecretScanModule {}
