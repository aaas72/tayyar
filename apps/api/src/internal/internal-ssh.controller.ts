import { timingSafeEqual } from 'node:crypto';
import { Body, Controller, Get, HttpCode, Inject, NotFoundException, Post, Query, Req, UnauthorizedException } from '@nestjs/common';
import type { Request } from 'express';
import { APP_CONFIG } from '../core/config/config.module.js';
import type { AppConfig } from '../core/config/env.js';
import {
  SshAuthorizeRequestSchema,
  SshGatewayService,
  type SshAuthorizeRequest,
  type SshAuthorizeResponse,
} from '../modules/git-transport/ssh-gateway.service.js';

/**
 * git-ssh's endpoints (ADR-013, ADR-040 §2) on the internal listener only.
 * Authenticated with GIT_SSH_INTERNAL_TOKEN; without one configured every
 * call is refused, so SSH is simply off.
 */
@Controller('internal/ssh')
export class InternalSshController {
  private readonly token: Buffer | null;

  constructor(
    private readonly gateway: SshGatewayService,
    @Inject(APP_CONFIG) config: AppConfig,
  ) {
    this.token = config.GIT_SSH_INTERNAL_TOKEN ? Buffer.from(config.GIT_SSH_INTERNAL_TOKEN) : null;
  }

  @Get('keys')
  async keys(@Req() req: Request, @Query('fingerprint') fingerprint: unknown): Promise<{ keyId: string; publicKey: string }> {
    this.check(req);
    const found = typeof fingerprint === 'string' ? await this.gateway.lookup(fingerprint) : null;
    if (!found) throw new NotFoundException();
    return found;
  }

  @Post('authorize')
  @HttpCode(200)
  authorize(@Req() req: Request, @Body({ schema: SshAuthorizeRequestSchema }) body: SshAuthorizeRequest): Promise<SshAuthorizeResponse> {
    this.check(req);
    return this.gateway.authorize(body);
  }

  private check(req: Request): void {
    const given = Buffer.from(/^Bearer\s+(\S+)$/i.exec(req.get('authorization') ?? '')?.[1] ?? '');
    if (!this.token || given.length !== this.token.length || !timingSafeEqual(given, this.token)) {
      throw new UnauthorizedException();
    }
  }
}
