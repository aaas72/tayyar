import { Global, Module } from '@nestjs/common';
import { AuditChainJobs } from './audit-chain.jobs.js';
import { AuditChainService } from './audit-chain.service.js';
import { AuditLogsController } from './audit-logs.controller.js';
import { AuditQueryService } from './audit-query.service.js';
import { AuditService } from './audit.service.js';

/** Global: every module that changes state records audit events. */
@Global()
@Module({
  controllers: [AuditLogsController],
  providers: [AuditService, AuditChainService, AuditChainJobs, AuditQueryService],
  exports: [AuditService, AuditChainService],
})
export class AuditModule {}
