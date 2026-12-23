import { Controller, Get, Query } from '@nestjs/common';
import { AdminProjectListQuerySchema, type AdminProjectList, type AdminProjectListQuery, type SystemStatus } from '@tayyar/shared';
import { Roles } from '../auth/auth.decorators.js';
import { AdminSystemService } from './admin-system.service.js';

/** Admin overview and the project list (Phase 9 plan §3); read only. */
@Roles('ADMIN', 'AUDITOR')
@Controller('v1/admin')
export class AdminSystemController {
  constructor(private readonly system: AdminSystemService) {}

  @Get('system')
  status(): Promise<SystemStatus> {
    return this.system.status();
  }

  @Get('projects')
  projects(@Query({ schema: AdminProjectListQuerySchema }) q: AdminProjectListQuery): Promise<AdminProjectList> {
    return this.system.projects(q);
  }
}
