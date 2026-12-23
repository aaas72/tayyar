import { Controller, Get } from '@nestjs/common';
import type { SystemAlertList } from '@tayyar/shared';
import { Roles } from '../auth/auth.decorators.js';
import { AlertsService } from './alerts.service.js';

/** ADR-056 §7: the alert list in the admin panel; read only. */
@Roles('ADMIN', 'AUDITOR')
@Controller('v1/admin/alerts')
export class AlertsController {
  constructor(private readonly alerts: AlertsService) {}

  @Get()
  list(): Promise<SystemAlertList> {
    return this.alerts.list();
  }
}
