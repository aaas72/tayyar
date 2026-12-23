import { timingSafeEqual } from 'node:crypto';
import { createReadStream } from 'node:fs';
import { pipeline } from 'node:stream/promises';
import { Body, Controller, Get, HttpCode, Inject, Param, ParseIntPipe, ParseUUIDPipe, Post, Put, Req, Res, UnauthorizedException } from '@nestjs/common';
import {
  CI_LEASE_HEADER,
  CiClaimRequestSchema,
  CiFinishRequestSchema,
  CiLogRequestSchema,
  CiStepUpdateSchema,
  type CiClaimRequest,
  type CiClaimResponse,
  type CiFinishRequest,
  type CiHeartbeatResponse,
  type CiLogRequest,
  type CiPagesResult,
  type CiStepUpdate,
} from '@tayyar/shared';
import type { Request, Response } from 'express';
import { APP_CONFIG } from '../core/config/config.module.js';
import type { AppConfig } from '../core/config/env.js';
import { CiRunnerService } from '../modules/ci/ci-runner.service.js';

/**
 * The CI runner's endpoints (ADR-060 §4) on the internal listener only.
 * Every call carries CI_RUNNER_TOKEN; calls about a job also carry its
 * lease token (X-Tayyar-Lease). Without CI_RUNNER_TOKEN every call is refused:
 * runs then stay queued.
 */
@Controller('internal/ci')
export class InternalCiController {
  private readonly token: Buffer | null;

  constructor(
    private readonly ci: CiRunnerService,
    @Inject(APP_CONFIG) config: AppConfig,
  ) {
    this.token = config.CI_RUNNER_TOKEN ? Buffer.from(config.CI_RUNNER_TOKEN) : null;
  }

  @Post('claim')
  @HttpCode(200)
  async claim(@Req() req: Request, @Body({ schema: CiClaimRequestSchema }) body: CiClaimRequest): Promise<CiClaimResponse> {
    this.check(req);
    return { job: await this.ci.claim(body) };
  }

  @Post('jobs/:id/heartbeat')
  @HttpCode(200)
  heartbeat(@Req() req: Request, @Param('id', ParseUUIDPipe) id: string): Promise<CiHeartbeatResponse> {
    return this.ci.heartbeat(id, this.lease(req));
  }

  /** `git archive --format=tar` of the job's commit. */
  @Get('jobs/:id/source')
  async source(@Req() req: Request, @Res() res: Response, @Param('id', ParseUUIDPipe) id: string): Promise<void> {
    const { path, cleanup } = await this.ci.source(id, this.lease(req));
    try {
      res.setHeader('Content-Type', 'application/x-tar');
      await pipeline(createReadStream(path), res);
    } finally {
      await cleanup();
    }
  }

  @Post('jobs/:id/log')
  @HttpCode(204)
  async log(@Req() req: Request, @Param('id', ParseUUIDPipe) id: string, @Body({ schema: CiLogRequestSchema }) body: CiLogRequest): Promise<void> {
    await this.ci.log(id, this.lease(req), body);
  }

  @Post('jobs/:id/steps/:index')
  @HttpCode(204)
  async step(
    @Req() req: Request,
    @Param('id', ParseUUIDPipe) id: string,
    @Param('index', ParseIntPipe) index: number,
    @Body({ schema: CiStepUpdateSchema }) body: CiStepUpdate,
  ): Promise<void> {
    await this.ci.step(id, this.lease(req), index, body);
  }

  @Post('jobs/:id/finish')
  @HttpCode(204)
  async finish(@Req() req: Request, @Param('id', ParseUUIDPipe) id: string, @Body({ schema: CiFinishRequestSchema }) body: CiFinishRequest): Promise<void> {
    await this.ci.finish(id, this.lease(req), body);
  }

  /**
   * ADR-066 §6: the Pages folder of a successful job as a tar stream
   * (application/x-tar); `?missing=1` with no body when the folder was not
   * there. The size limit is enforced while reading.
   */
  @Put('jobs/:id/pages')
  @HttpCode(200)
  pages(@Req() req: Request, @Param('id', ParseUUIDPipe) id: string): Promise<CiPagesResult> {
    const lease = this.lease(req);
    return this.ci.pages(id, lease, req.query.missing === '1' ? null : req);
  }

  private lease(req: Request): string {
    this.check(req);
    const lease = req.get(CI_LEASE_HEADER) ?? '';
    if (!/^[A-Za-z0-9_-]{32,128}$/.test(lease)) throw new UnauthorizedException('invalid_lease');
    return lease;
  }

  private check(req: Request): void {
    const given = Buffer.from(/^Bearer\s+(\S+)$/i.exec(req.get('authorization') ?? '')?.[1] ?? '');
    if (!this.token || given.length !== this.token.length || !timingSafeEqual(given, this.token)) {
      throw new UnauthorizedException();
    }
  }
}
