import { Body, Controller, HttpCode, Post, Req, UnauthorizedException } from '@nestjs/common';
import type { Request } from 'express';
import { HookContextService, type HookClaims } from '../modules/git-transport/hook-context.service.js';
import { HookRequestSchema, PushPolicyService, type HookRequest, type HookVerdict } from '../modules/git-transport/push-policy.service.js';

/**
 * Hook endpoints (GIT_ENGINE §9) on the internal listener only (ADR-027).
 * The hook token names the repository and the user; nothing in the body
 * can widen that.
 */
@Controller('internal/hooks')
export class InternalHooksController {
  constructor(
    private readonly tokens: HookContextService,
    private readonly policy: PushPolicyService,
  ) {}

  @Post('pre-receive')
  @HttpCode(200)
  preReceive(@Req() req: Request, @Body({ schema: HookRequestSchema }) body: HookRequest): Promise<HookVerdict> {
    return this.policy.preReceive(this.claims(req), body);
  }

  @Post('post-receive')
  @HttpCode(200)
  postReceive(@Req() req: Request, @Body({ schema: HookRequestSchema }) body: HookRequest): Promise<HookVerdict> {
    return this.policy.postReceive(this.claims(req), body);
  }

  private claims(req: Request): HookClaims {
    const token = /^Bearer\s+(\S+)$/i.exec(req.get('authorization') ?? '')?.[1];
    const claims = this.tokens.verify(token);
    if (!claims) throw new UnauthorizedException('invalid_hook_token');
    return claims;
  }
}
