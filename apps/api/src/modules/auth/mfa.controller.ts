import {
  Body,
  Controller,
  HttpCode,
  HttpStatus,
  Injectable,
  NotFoundException,
  Post,
  Res,
  UnauthorizedException,
  UseGuards,
  type CanActivate,
} from '@nestjs/common';
import { Throttle } from '@nestjs/throttler';
import {
  MfaVerifyRequestSchema,
  PasswordAndCodeRequestSchema,
  TotpConfirmRequestSchema,
  TotpSetupRequestSchema,
  type LoginResponse,
  type MfaVerifyRequest,
  type RecoveryCodesResponse,
  type TotpSetupResponse,
} from '@tayyar/shared';
import type { Response } from 'express';
import type { z } from 'zod';
import { Client, type ClientContext } from '../../core/http/client-context.js';
import { AllowSessionStates, CurrentSession } from './auth.decorators.js';
import { MfaFlowService } from './mfa-flow.service.js';
import { MfaService } from './mfa.service.js';
import { clearSessionCookie, setSessionCookie } from './session-cookie.js';
import type { ValidSession } from './session.service.js';

/** SECURITY §7: MFA endpoints, 10 requests per 5 minutes per IP. */
export const MFA_THROTTLE = { default: { limit: 10, ttl: 300_000 } };

/** While MFA is off (ADR-061) its routes do not exist. Runs after the global AuthGuard. */
@Injectable()
export class MfaActiveGuard implements CanActivate {
  constructor(private readonly mfa: MfaService) {}

  canActivate(): boolean {
    if (!this.mfa.active) throw new NotFoundException('mfa_disabled');
    return true;
  }
}

@Throttle(MFA_THROTTLE)
@UseGuards(MfaActiveGuard)
@Controller('v1/auth/mfa')
export class MfaController {
  constructor(private readonly flows: MfaFlowService) {}

  /** Second login step: TOTP code or a recovery code. */
  @AllowSessionStates('MFA_PENDING')
  @Post('verify')
  @HttpCode(HttpStatus.OK)
  async verify(
    @CurrentSession() current: ValidSession,
    @Body({ schema: MfaVerifyRequestSchema }) body: MfaVerifyRequest,
    @Res({ passthrough: true }) res: Response,
    @Client() client: ClientContext,
  ): Promise<LoginResponse> {
    const result = await this.flows.verifyLogin(current, body, client);
    if (result.kind === 'invalid') {
      if (result.sessionRevoked) {
        clearSessionCookie(res);
        throw new UnauthorizedException('mfa_attempts_exceeded');
      }
      throw new UnauthorizedException('invalid_code');
    }
    setSessionCookie(res, result.token, result.session.absoluteExpiresAt);
    return { status: 'ACTIVE' };
  }

  @AllowSessionStates('MFA_ENROLLMENT', 'ACTIVE')
  @Post('totp/setup')
  @HttpCode(HttpStatus.OK)
  setup(
    @CurrentSession() current: ValidSession,
    @Body({ schema: TotpSetupRequestSchema }) body: z.infer<typeof TotpSetupRequestSchema>,
    @Res({ passthrough: true }) res: Response,
  ): Promise<TotpSetupResponse> {
    res.setHeader('Cache-Control', 'no-store');
    return this.flows.setup(current, body.password);
  }

  @AllowSessionStates('MFA_ENROLLMENT', 'ACTIVE')
  @Post('totp/confirm')
  @HttpCode(HttpStatus.OK)
  async confirm(
    @CurrentSession() current: ValidSession,
    @Body({ schema: TotpConfirmRequestSchema }) body: z.infer<typeof TotpConfirmRequestSchema>,
    @Res({ passthrough: true }) res: Response,
    @Client() client: ClientContext,
  ): Promise<RecoveryCodesResponse> {
    const { recoveryCodes, token, session } = await this.flows.confirm(current, body.code, client);
    setSessionCookie(res, token, session.absoluteExpiresAt);
    res.setHeader('Cache-Control', 'no-store');
    return { recoveryCodes };
  }

  @Post('totp/disable')
  @HttpCode(HttpStatus.NO_CONTENT)
  async disable(
    @CurrentSession() current: ValidSession,
    @Body({ schema: PasswordAndCodeRequestSchema }) body: z.infer<typeof PasswordAndCodeRequestSchema>,
    @Client() client: ClientContext,
  ): Promise<void> {
    await this.flows.disable(current, body.password, body.code, client);
  }

  @Post('recovery-codes')
  @HttpCode(HttpStatus.OK)
  regenerate(
    @CurrentSession() current: ValidSession,
    @Body({ schema: PasswordAndCodeRequestSchema }) body: z.infer<typeof PasswordAndCodeRequestSchema>,
    @Res({ passthrough: true }) res: Response,
    @Client() client: ClientContext,
  ): Promise<RecoveryCodesResponse> {
    res.setHeader('Cache-Control', 'no-store');
    return this.flows.regenerateRecoveryCodes(current, body.password, body.code, client);
  }
}
