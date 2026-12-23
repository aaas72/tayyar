import { ConflictException, Controller, Get, HttpCode, Post, Query } from '@nestjs/common';
import { MaintenanceRunQuerySchema, type MaintenanceRunList, type MaintenanceRunQuery } from '@tayyar/shared';
import { auditActorOf, CurrentAuth, Roles, type AuthContext } from '../auth/auth.decorators.js';
import { MaintenanceService } from './maintenance.service.js';
import { ReconcileBusyError } from './reconcile.js';
import { RepoJobBusyError, type RepoJobKind } from './repo-maintenance.js';

/**
 * ADR-050 §7, §9: start a reconcile (ADMIN; report only, repairs need the
 * command line's --apply), see backup / restore / reconcile / audit
 * verification runs (ADMIN, AUDITOR).
 */
@Roles('ADMIN', 'AUDITOR')
@Controller('v1/admin')
export class AdminMaintenanceController {
  constructor(private readonly maintenance: MaintenanceService) {}

  @Roles('ADMIN')
  @Post('reconcile')
  @HttpCode(202)
  async reconcile(@CurrentAuth() auth: AuthContext): Promise<{ runId: string }> {
    try {
      const { runId } = await this.maintenance.startReconcile(auditActorOf(auth), auth.user.id);
      return { runId };
    } catch (error) {
      if (error instanceof ReconcileBusyError) throw new ConflictException('reconcile_running');
      throw error;
    }
  }

  /** ADR-081: run the nightly maintenance now. */
  @Roles('ADMIN')
  @Post('repo-maintenance')
  @HttpCode(202)
  repoMaintenance(@CurrentAuth() auth: AuthContext): Promise<{ runId: string }> {
    return this.startRepoJob('repo_maintenance', auth);
  }

  /** ADR-081: check every repository now (the weekly job checks a sample). */
  @Roles('ADMIN')
  @Post('repo-fsck')
  @HttpCode(202)
  repoFsck(@CurrentAuth() auth: AuthContext): Promise<{ runId: string }> {
    return this.startRepoJob('repo_fsck', auth);
  }

  private async startRepoJob(kind: RepoJobKind, auth: AuthContext): Promise<{ runId: string }> {
    try {
      const { runId } = await this.maintenance.startRepoJob(kind, auditActorOf(auth), auth.user.id);
      return { runId };
    } catch (error) {
      if (error instanceof RepoJobBusyError) throw new ConflictException('repo_maintenance_running');
      throw error;
    }
  }

  @Get('maintenance-runs')
  async runs(@Query({ schema: MaintenanceRunQuerySchema }) q: MaintenanceRunQuery): Promise<MaintenanceRunList> {
    return { items: await this.maintenance.runs(q) };
  }
}
