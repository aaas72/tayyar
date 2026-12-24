import { Body, Controller, Delete, Get, HttpCode, HttpStatus, Param, Post, Req, Res, UnauthorizedException } from '@nestjs/common';
import { Throttle } from '@nestjs/throttler';
import {
  CreateDeployLinkRequestSchema,
  DeployLinkCodeSchema,
  DeployLinkExchangeRequestSchema,
  DeployReportRequestSchema,
  UuidParamSchema,
  type CreateDeployLinkRequest,
  type DeployLink,
  type DeployLinkExchangeRequest,
  type DeployReportRequest,
  type DeployTargetList,
} from '@tayyar/shared';
import type { Request, Response } from 'express';
import { Client, type ClientContext } from '../../core/http/client-context.js';
import { auditActorOf, CurrentAuth, Public, type AuthContext } from '../auth/auth.decorators.js';
import { CurrentGrant, RequirePermission, type ResourceGrant } from '../rbac/permission.guard.js';
import { RepositoryResolver, type ResolvedRepository } from '../repositories/repository.resolver.js';
import { DeployService } from './deploy.service.js';

type Grant = ResourceGrant<ResolvedRepository>;

/** Code guesses per IP; a code has 144 random bits and lives 10 minutes. */
export const DEPLOY_LINK_THROTTLE = { default: { limit: 10, ttl: 60_000 } };
/** A server reports a deployment, not a stream of them. */
export const DEPLOY_REPORT_THROTTLE = { default: { limit: 30, ttl: 60_000 } };

function plain(res: Response, text: string): string {
  res.type('text/plain; charset=utf-8').setHeader('Cache-Control', 'no-store');
  return text;
}

/** "Connect a server" (ADR-082): the repository's maintainers manage its servers. Session only: a token cannot mint a token. */
@Controller('v1/repos')
export class DeployTargetsController {
  constructor(private readonly deploy: DeployService) {}

  @Get(':namespace/:repo/deploy-targets')
  @RequirePermission('repository.settings', RepositoryResolver)
  async list(@CurrentGrant() grant: Grant): Promise<DeployTargetList> {
    return { items: await this.deploy.list(grant) };
  }

  @Post(':namespace/:repo/deploy-targets/link')
  @HttpCode(HttpStatus.CREATED)
  @RequirePermission('repository.settings', RepositoryResolver)
  link(
    @CurrentGrant() grant: Grant,
    @CurrentAuth() auth: AuthContext,
    @Body({ schema: CreateDeployLinkRequestSchema }) body: CreateDeployLinkRequest,
    @Client() client: ClientContext,
  ): Promise<DeployLink> {
    return this.deploy.issueLink(grant, { type: 'USER', id: auth.user.id, username: auth.user.username }, body, client);
  }

  @Delete(':namespace/:repo/deploy-targets/:id')
  @HttpCode(HttpStatus.NO_CONTENT)
  @RequirePermission('repository.settings', RepositoryResolver)
  async revoke(@CurrentGrant() grant: Grant, @CurrentAuth() auth: AuthContext, @Param('id', { schema: UuidParamSchema }) id: string, @Client() client: ClientContext): Promise<void> {
    await this.deploy.revoke(grant, auditActorOf(auth), id, client);
  }
}

/** What the server's script calls: public routes, the code or the deploy token is the proof. */
@Controller('v1/deploy')
export class DeployConnectController {
  constructor(private readonly deploy: DeployService) {}

  @Public()
  @Get('connect/:code')
  async script(@Param('code', { schema: DeployLinkCodeSchema }) code: string, @Res({ passthrough: true }) res: Response): Promise<string> {
    return plain(res, await this.deploy.script(code));
  }

  @Public()
  @Throttle(DEPLOY_LINK_THROTTLE)
  @Post('connect/exchange')
  @HttpCode(HttpStatus.OK)
  async exchange(
    @Body({ schema: DeployLinkExchangeRequestSchema }) body: DeployLinkExchangeRequest,
    @Client() client: ClientContext,
    @Res({ passthrough: true }) res: Response,
  ): Promise<string> {
    return plain(res, await this.deploy.exchange(body.code, body.host, client));
  }

  @Public()
  @Throttle(DEPLOY_REPORT_THROTTLE)
  @Post('report')
  @HttpCode(HttpStatus.NO_CONTENT)
  async report(@Req() req: Request, @Body({ schema: DeployReportRequestSchema }) body: DeployReportRequest): Promise<void> {
    const token = /^Bearer\s+(\S+)$/i.exec(req.get('authorization') ?? '')?.[1];
    if (!token || !(await this.deploy.report(token, body))) throw new UnauthorizedException('invalid_token');
  }
}
