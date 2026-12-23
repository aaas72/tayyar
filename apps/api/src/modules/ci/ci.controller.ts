import { Body, Controller, Delete, Get, HttpCode, HttpStatus, Param, ParseIntPipe, ParseUUIDPipe, Post, Put, Query, Res } from '@nestjs/common';
import {
  CiLogQuerySchema,
  CiRunListQuerySchema,
  PutCiSecretRequestSchema,
  type CiLog,
  type CiRun,
  type CiRunList,
  type CiRunListQuery,
  type CiSecret,
  type CiSecretList,
  CommitStatusBatchQuerySchema,
  type CommitStatusBatch,
  type CommitStatuses,
  type PutCiSecretRequest,
} from '@tayyar/shared';
import type { Response } from 'express';
import type { z } from 'zod';
import { Client, type ClientContext } from '../../core/http/client-context.js';
import { AllowPat, CurrentAuth, type AuthContext } from '../auth/auth.decorators.js';
import { CurrentGrant, RequirePermission, type ResourceGrant } from '../rbac/permission.guard.js';
import { RepositoryResolver, type ResolvedRepository } from '../repositories/repository.resolver.js';
import { CiSecretsService } from './ci-secrets.service.js';
import { CiService } from './ci.service.js';

type Grant = ResourceGrant<ResolvedRepository>;

/**
 * CI for users (ADR-060 §9-14, PHASE_12 plan §3): runs, jobs, logs and
 * commit statuses for readers; re-run and cancel with ci.run; secrets with
 * repository.settings (values are never returned).
 */
@Controller('v1/repos')
export class CiController {
  constructor(
    private readonly ci: CiService,
    private readonly secrets: CiSecretsService,
  ) {}

  @Get(':namespace/:repo/ci/runs')
  @AllowPat('api:read')
  @RequirePermission('repository.read', RepositoryResolver)
  list(@CurrentGrant() grant: Grant, @Query({ schema: CiRunListQuerySchema }) q: CiRunListQuery): Promise<CiRunList> {
    return this.ci.list(grant, q);
  }

  @Get(':namespace/:repo/ci/runs/:number')
  @AllowPat('api:read')
  @RequirePermission('repository.read', RepositoryResolver)
  get(@CurrentGrant() grant: Grant, @Param('number', ParseIntPipe) number: number): Promise<CiRun> {
    return this.ci.get(grant, number);
  }

  @Post(':namespace/:repo/ci/runs/:number/rerun')
  @HttpCode(HttpStatus.CREATED)
  @AllowPat('api:write')
  @RequirePermission('ci.run', RepositoryResolver)
  rerun(@CurrentGrant() grant: Grant, @CurrentAuth() auth: AuthContext, @Param('number', ParseIntPipe) number: number, @Client() client: ClientContext): Promise<CiRun> {
    return this.ci.rerun(grant, auth, number, client);
  }

  @Post(':namespace/:repo/ci/runs/:number/cancel')
  @HttpCode(HttpStatus.OK)
  @AllowPat('api:write')
  @RequirePermission('ci.run', RepositoryResolver)
  cancel(@CurrentGrant() grant: Grant, @CurrentAuth() auth: AuthContext, @Param('number', ParseIntPipe) number: number, @Client() client: ClientContext): Promise<CiRun> {
    return this.ci.cancel(grant, auth, number, client);
  }

  @Get(':namespace/:repo/ci/jobs/:id/log')
  @AllowPat('api:read')
  @RequirePermission('repository.read', RepositoryResolver)
  log(@CurrentGrant() grant: Grant, @Param('id', ParseUUIDPipe) id: string, @Query({ schema: CiLogQuerySchema }) q: z.infer<typeof CiLogQuerySchema>): Promise<CiLog> {
    return this.ci.log(grant, id, q.after);
  }

  @Get(':namespace/:repo/commits/:sha/statuses')
  @AllowPat('api:read')
  @RequirePermission('repository.read', RepositoryResolver)
  statuses(@CurrentGrant() grant: Grant, @Param('sha') sha: string): Promise<CommitStatuses> {
    return this.ci.statuses(grant, sha);
  }

  @Get(':namespace/:repo/commit-statuses')
  @AllowPat('api:read')
  @RequirePermission('repository.read', RepositoryResolver)
  statusBatch(@CurrentGrant() grant: Grant, @Query({ schema: CommitStatusBatchQuerySchema }) q: z.infer<typeof CommitStatusBatchQuerySchema>): Promise<CommitStatusBatch> {
    return this.ci.statusBatch(grant, q.shas);
  }

  @Get(':namespace/:repo/ci/secrets')
  @AllowPat('api:read')
  @RequirePermission('repository.settings', RepositoryResolver)
  listSecrets(@CurrentGrant() grant: Grant): Promise<CiSecretList> {
    return this.secrets.list(grant);
  }

  @Put(':namespace/:repo/ci/secrets/:name')
  @AllowPat('api:write')
  @RequirePermission('repository.settings', RepositoryResolver)
  async putSecret(
    @CurrentGrant() grant: Grant,
    @CurrentAuth() auth: AuthContext,
    @Param('name') name: string,
    @Body({ schema: PutCiSecretRequestSchema }) body: PutCiSecretRequest,
    @Client() client: ClientContext,
    @Res({ passthrough: true }) res: Response,
  ): Promise<CiSecret> {
    const { secret, created } = await this.secrets.put(grant, auth, name, body.value, client);
    res.status(created ? HttpStatus.CREATED : HttpStatus.OK);
    return secret;
  }

  @Delete(':namespace/:repo/ci/secrets/:name')
  @HttpCode(HttpStatus.NO_CONTENT)
  @AllowPat('api:write')
  @RequirePermission('repository.settings', RepositoryResolver)
  async deleteSecret(@CurrentGrant() grant: Grant, @CurrentAuth() auth: AuthContext, @Param('name') name: string, @Client() client: ClientContext): Promise<void> {
    await this.secrets.remove(grant, auth, name, client);
  }
}
