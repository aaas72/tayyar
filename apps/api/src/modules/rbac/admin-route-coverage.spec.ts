import { readdirSync } from 'node:fs';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { RequestMethod } from '@nestjs/common';
import { METHOD_METADATA, PATH_METADATA } from '@nestjs/common/constants.js';
import { AdminSystemController } from '../admin-system/admin-system.controller.js';
import { AlertsController } from '../alerts/alerts.controller.js';
import { AuditLogsController } from '../audit/audit-logs.controller.js';
import { IS_PUBLIC, PAT_SCOPE, REQUIRED_ROLES } from '../auth/auth.decorators.js';
import { CiAdminController } from '../ci/ci-admin.controller.js';
import { CodeSearchAdminController } from '../code-search/code-search.controller.js';
import { AdminEmailController } from '../email/admin-email.controller.js';
import { AdminMaintenanceController } from '../maintenance/admin-maintenance.controller.js';
import { AdminPagesController } from '../pages/pages.controller.js';
import { SecurityAdminController } from '../security-alerts/security-alerts.controller.js';
import { AdminReposController } from '../repositories/admin-repos.controller.js';
import { AdminUsersController } from '../users/admin-users.controller.js';

/**
 * P9-11 regression (SECURITY §5.4, §6): every /api/v1/admin route names its
 * system roles, none is public or reachable with a PAT, and AUDITOR is
 * read-only except for the writes listed here on purpose.
 */
const CONTROLLERS = [AdminUsersController, AdminReposController, AuditLogsController, AdminSystemController, AdminEmailController, AdminMaintenanceController, AlertsController, CiAdminController, AdminPagesController, CodeSearchAdminController, SecurityAdminController];
/** Audit chain verification only reads the log and records its result. */
const AUDITOR_WRITES = new Set(['AuditLogsController.verify']);

const routes = CONTROLLERS.flatMap((controller) => {
  const proto = controller.prototype as unknown as Record<string, object>;
  return Object.getOwnPropertyNames(proto)
    .filter((name) => name !== 'constructor' && Reflect.getMetadata(PATH_METADATA, proto[name]!) !== undefined)
    .map((name) => {
      const handler = proto[name]!;
      const meta = <T>(key: string): T | undefined => (Reflect.getMetadata(key, handler) ?? Reflect.getMetadata(key, controller)) as T | undefined;
      return {
        id: `${controller.name}.${name}`,
        base: Reflect.getMetadata(PATH_METADATA, controller) as string,
        write: Reflect.getMetadata(METHOD_METADATA, handler) !== RequestMethod.GET,
        roles: meta<string[]>(REQUIRED_ROLES),
        isPublic: meta<boolean>(IS_PUBLIC),
        pat: meta<string>(PAT_SCOPE),
      };
    });
});

describe('admin route coverage (P9-11)', () => {
  it('lists every controller under v1/admin', async () => {
    const modules = join(import.meta.dirname, '..');
    const found: string[] = [];
    for (const file of readdirSync(modules, { recursive: true, encoding: 'utf8' }).filter((f) => f.endsWith('.controller.ts'))) {
      for (const value of Object.values(await import(pathToFileURL(join(modules, file)).href))) {
        const path: unknown = typeof value === 'function' ? Reflect.getMetadata(PATH_METADATA, value) : undefined;
        if (typeof path === 'string' && /^\/?v1\/admin(\/|$)/.test(path)) found.push((value as { name: string }).name);
      }
    }
    expect(found.sort()).toEqual(CONTROLLERS.map((c) => c.name).sort());
    expect(routes.length).toBeGreaterThanOrEqual(18);
  });

  it.each(routes.map((r) => [r.id, r]))('%s needs a system role and a session', (_id, r) => {
    expect(r.roles?.length).toBeGreaterThan(0);
    expect(r.roles!.every((role) => role === 'ADMIN' || role === 'AUDITOR')).toBe(true);
    expect(r.isPublic).toBeFalsy();
    expect(r.pat).toBeUndefined();
  });

  it('AUDITOR writes nothing except the listed routes', () => {
    const auditorWrites = routes.filter((r) => r.write && r.roles!.includes('AUDITOR')).map((r) => r.id);
    expect(new Set(auditorWrites)).toEqual(AUDITOR_WRITES);
  });
});
