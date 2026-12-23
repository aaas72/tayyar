import { Module } from '@nestjs/common';
import { ConfigModule } from './core/config/config.module.js';
import { HealthModule } from './core/health/health.module.js';
import { PrismaModule } from './core/prisma/prisma.module.js';
import { SchedulerModule } from './core/scheduler/scheduler.module.js';
import { AuditModule } from './modules/audit/audit.module.js';
import { EmailModule } from './modules/email/email.module.js';
import { MaintenanceModule } from './modules/maintenance/maintenance.module.js';
import { AdminSystemModule } from './modules/admin-system/admin-system.module.js';
import { AlertsModule } from './modules/alerts/alerts.module.js';
import { AuthModule } from './modules/auth/auth.module.js';
import { GitTransportModule } from './modules/git-transport/git-transport.module.js';
import { ProjectsModule } from './modules/projects/projects.module.js';
import { NotificationsModule } from './modules/notifications/notifications.module.js';
import { ReleasesModule } from './modules/releases/releases.module.js';
import { IssuesModule } from './modules/issues/issues.module.js';
import { CiModule } from './modules/ci/ci.module.js';
import { PagesModule } from './modules/pages/pages.module.js';
import { PullRequestsModule } from './modules/pull-requests/pull-requests.module.js';
import { RepositoriesModule } from './modules/repositories/repositories.module.js';
import { UsersModule } from './modules/users/users.module.js';
import { CodeOwnersApiModule } from './modules/code-owners/code-owners-api.module.js';
import { SuggestionsModule } from './modules/suggestions/suggestions.module.js';
import { WebEditModule } from './modules/web-edit/web-edit.module.js';
import { CodeSearchModule } from './modules/code-search/code-search.module.js';
import { SecurityAlertsModule } from './modules/security-alerts/security-alerts.module.js';

import { DeployModule } from './modules/deploy/deploy.module.js';

@Module({
  imports: [ConfigModule, PrismaModule, HealthModule, SchedulerModule, AuditModule, EmailModule, AuthModule, UsersModule, ProjectsModule, RepositoriesModule, PullRequestsModule, WebEditModule, SuggestionsModule, CodeOwnersApiModule, CodeSearchModule, SecurityAlertsModule, IssuesModule, CiModule, PagesModule, ReleasesModule, NotificationsModule, GitTransportModule, DeployModule, MaintenanceModule, AdminSystemModule, AlertsModule],
})
export class AppModule {}
