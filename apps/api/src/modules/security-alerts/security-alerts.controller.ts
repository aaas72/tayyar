import { createWriteStream } from 'node:fs';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Transform } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import {
  Body,
  ConflictException,
  Controller,
  Get,
  HttpCode,
  HttpStatus,
  Param,
  PayloadTooLargeException,
  Post,
  Query,
  Req,
  UnprocessableEntityException,
  UnsupportedMediaTypeException,
} from '@nestjs/common';
import {
  ADVISORY_UPLOAD_MAX_BYTES,
  DismissSecurityAlertSchema,
  SecurityAlertListQuerySchema,
  UuidParamSchema,
  type AdvisoryStatus,
  type DismissSecurityAlert,
  type SecurityAlert,
  type SecurityAlertList,
  type SecuritySummary,
} from '@tayyar/shared';
import type { Request } from 'express';
import { z } from 'zod';
import { Client, type ClientContext } from '../../core/http/client-context.js';
import { AllowPat, auditActorOf, CurrentAuth, Roles, type AuthContext } from '../auth/auth.decorators.js';
import { CurrentGrant, RequirePermission, type ResourceGrant } from '../rbac/permission.guard.js';
import { RepositoryResolver, type ResolvedRepository } from '../repositories/repository.resolver.js';
import { AdvisoryImportError } from './advisory-importer.js';
import { AdvisorySyncService } from './advisory-sync.service.js';
import { SecurityAlertsService } from './security-alerts.service.js';

type Grant = ResourceGrant<ResolvedRepository>;
const EcosystemParam = z.enum(['npm', 'PyPI']);

/** Dependency alerts of a repository (ADR-074 §5, §7). */
@Controller('v1/repos')
export class SecurityAlertsController {
  constructor(private readonly alerts: SecurityAlertsService) {}

  @Get(':namespace/:repo/security/alerts')
  @AllowPat('api:read')
  @RequirePermission('repository.read', RepositoryResolver)
  list(@CurrentGrant() grant: Grant, @Query({ schema: SecurityAlertListQuerySchema }) q: z.infer<typeof SecurityAlertListQuerySchema>): Promise<SecurityAlertList> {
    return this.alerts.list(grant, q);
  }

  @Post(':namespace/:repo/security/alerts/:id/dismiss')
  @AllowPat('api:write')
  @RequirePermission('security_alert.manage', RepositoryResolver)
  dismiss(
    @CurrentGrant() grant: Grant,
    @CurrentAuth() auth: AuthContext,
    @Param('id', { schema: UuidParamSchema }) id: string,
    @Body({ schema: DismissSecurityAlertSchema }) body: DismissSecurityAlert,
    @Client() client: ClientContext,
  ): Promise<SecurityAlert> {
    return this.alerts.dismiss(grant, auth, id, body, client);
  }

  @Post(':namespace/:repo/security/alerts/:id/reopen')
  @AllowPat('api:write')
  @RequirePermission('security_alert.manage', RepositoryResolver)
  reopen(@CurrentGrant() grant: Grant, @CurrentAuth() auth: AuthContext, @Param('id', { schema: UuidParamSchema }) id: string, @Client() client: ClientContext): Promise<SecurityAlert> {
    return this.alerts.reopen(grant, auth, id, client);
  }
}

/**
 * The advisory data (ADMIN; ADR-074 §2, §7) and the summary of every
 * repository (ADMIN, AUDITOR). Imports run in the background: 202, then
 * the status shows `busy` until it is over and the result or the error.
 */
@Roles('ADMIN', 'AUDITOR')
@Controller('v1/admin/security')
export class SecurityAdminController {
  constructor(
    private readonly sync: AdvisorySyncService,
    private readonly alerts: SecurityAlertsService,
  ) {}

  @Get('summary')
  summary(): Promise<SecuritySummary> {
    return this.alerts.summary();
  }

  @Roles('ADMIN')
  @Get('advisories')
  status(): Promise<AdvisoryStatus> {
    return this.sync.status();
  }

  @Roles('ADMIN')
  @Post('advisories/sync')
  @HttpCode(HttpStatus.ACCEPTED)
  syncNow(@CurrentAuth() auth: AuthContext): Promise<AdvisoryStatus> {
    try {
      this.sync.startSync({ source: 'online', actor: auditActorOf(auth), userId: auth.user.id });
    } catch (error) {
      throw refused(error);
    }
    return this.sync.status();
  }

  /** The archive is the raw body (application/zip), streamed to a private temporary file. */
  @Roles('ADMIN')
  @Post('advisories/:ecosystem/upload')
  @HttpCode(HttpStatus.ACCEPTED)
  async upload(@CurrentAuth() auth: AuthContext, @Param('ecosystem', { schema: EcosystemParam }) ecosystem: 'npm' | 'PyPI', @Req() req: Request): Promise<AdvisoryStatus> {
    const type = (req.get('content-type') ?? '').split(';')[0]!.trim().toLowerCase();
    if (type !== 'application/zip' && type !== 'application/octet-stream') throw new UnsupportedMediaTypeException('zip_expected');
    if (Number(req.get('content-length') ?? '0') > ADVISORY_UPLOAD_MAX_BYTES) throw new PayloadTooLargeException('advisory_archive_too_large');
    if (this.sync.busy) throw new ConflictException('advisory_import_running');
    const dir = await mkdtemp(join(tmpdir(), 'tayyar-osv-upload-'));
    const file = join(dir, 'all.zip');
    let bytes = 0;
    try {
      await pipeline(
        req,
        new Transform({
          transform(chunk: Buffer, _enc, done) {
            bytes += chunk.length;
            done(bytes > ADVISORY_UPLOAD_MAX_BYTES ? new PayloadTooLargeException('advisory_archive_too_large') : null, chunk);
          },
        }),
        createWriteStream(file, { mode: 0o600 }),
      );
      if (bytes === 0) throw new UnprocessableEntityException('advisory_archive_empty');
      this.sync.startImport(ecosystem, file, { source: 'upload', actor: auditActorOf(auth), userId: auth.user.id }, dir);
    } catch (error) {
      await rm(dir, { recursive: true, force: true });
      throw refused(error);
    }
    return this.sync.status();
  }
}

function refused(error: unknown): unknown {
  if (error instanceof AdvisoryImportError) return new ConflictException({ statusCode: 409, error: 'Conflict', message: 'advisory_import_refused', detail: error.text.code, ...(error.text.params ? { params: error.text.params } : {}) });
  return error;
}
