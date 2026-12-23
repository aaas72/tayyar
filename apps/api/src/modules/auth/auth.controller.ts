import { APP_CONFIG } from '../../core/config/config.module.js';
import type { AppConfig } from '../../core/config/env.js';
import {
  Body,
  Controller,
  Delete,
  Get,
  HttpCode,
  HttpException,
  HttpStatus,
  Inject,
  NotFoundException,
  Param,
  Post,
  Req,
  Res,
  UnauthorizedException,
} from '@nestjs/common';
import { Throttle } from '@nestjs/throttler';
import {
  LoginRequestSchema,
  PasswordChangeRequestSchema,
  PasswordResetRequestSchema,
  ForgotPasswordRequestSchema,
  type AuthFeatures,
  type ForgotPasswordRequest,
  UuidParamSchema,
  type LoginRequest,
  type PasswordChangeRequest,
  type PasswordResetRequest,
  type LoginResponse,
  type SessionInfo,
  type SessionListItem,
  isLocale,
} from '@tayyar/shared';
import type { Request, Response } from 'express';
import { Client, type ClientContext } from '../../core/http/client-context.js';
import { PrismaService } from '../../core/prisma/prisma.service.js';
import { readCookie } from '../../core/http/cookies.js';
import { AllowSessionStates, CurrentSession, Public } from './auth.decorators.js';
import { AuthService } from './auth.service.js';
import { ForgotPasswordService } from './forgot-password.service.js';
import { MfaService } from './mfa.service.js';
import { PasswordFlowService } from './password-flow.service.js';
import { clearSessionCookie, setSessionCookie } from './session-cookie.js';
import { SESSION_COOKIE, SessionService, type ValidSession } from './session.service.js';

/** SECURITY §7: per-IP limits for the sensitive public routes. */
export const LOGIN_THROTTLE = { default: { limit: 20, ttl: 60_000 } };
export const RESET_THROTTLE = { default: { limit: 10, ttl: 3_600_000 } };

@Controller('v1/auth')
export class AuthController {
  constructor(
    private readonly auth: AuthService,
    private readonly sessions: SessionService,
    private readonly passwordFlows: PasswordFlowService,
    private readonly mfa: MfaService,
    private readonly prisma: PrismaService,
    private readonly forgot: ForgotPasswordService,
    @Inject(APP_CONFIG) private readonly config: AppConfig,
  ) {}

  @Public()
  @Throttle(LOGIN_THROTTLE)
  @Post('login')
  @HttpCode(HttpStatus.OK)
  async login(
    @Body({ schema: LoginRequestSchema }) body: LoginRequest,
    @Req() req: Request,
    @Res({ passthrough: true }) res: Response,
    @Client() client: ClientContext,
  ): Promise<LoginResponse> {
    const result = await this.auth.login(body, readCookie(req.headers.cookie, SESSION_COOKIE), client);
    if (result.kind === 'locked') {
      res.setHeader('Retry-After', String(result.retryAfterSeconds));
      throw new HttpException('too_many_attempts', HttpStatus.TOO_MANY_REQUESTS);
    }
    if (result.kind === 'invalid') throw new UnauthorizedException('invalid_credentials');
    setSessionCookie(res, result.token, result.session.absoluteExpiresAt);
    return { status: result.status };
  }

  /** What the sign-in page may offer (ADR-048 §1). */
  @Public()
  @Get('features')
  features(): AuthFeatures {
    return { passwordResetByEmail: this.forgot.enabled };
  }

  /**
   * "Forgot password" (ADR-048 §5): always 202 after the same minimum time,
   * whether or not the account exists. Not there while e-mail is off.
   */
  @Public()
  @Post('password/forgot')
  @HttpCode(HttpStatus.ACCEPTED)
  async passwordForgot(@Body({ schema: ForgotPasswordRequestSchema }) body: ForgotPasswordRequest, @Client() client: ClientContext): Promise<void> {
    if (!this.forgot.enabled) throw new NotFoundException();
    await this.forgot.request(body.login, client);
  }

  /** Completes an admin-issued or e-mailed activation or reset link (ADR-031, ADR-048). */
  @Public()
  @Throttle(RESET_THROTTLE)
  @Post('password/reset')
  @HttpCode(HttpStatus.NO_CONTENT)
  async passwordReset(
    @Body({ schema: PasswordResetRequestSchema }) body: PasswordResetRequest,
    @Client() client: ClientContext,
  ): Promise<void> {
    await this.passwordFlows.completeReset(body, client);
  }

  /** Other sessions end; this one gets a new token (and CSRF token). */
  @Throttle({ default: { limit: 10, ttl: 300_000 } })
  @Post('password/change')
  @HttpCode(HttpStatus.NO_CONTENT)
  async passwordChange(
    @CurrentSession() current: ValidSession,
    @Body({ schema: PasswordChangeRequestSchema }) body: PasswordChangeRequest,
    @Res({ passthrough: true }) res: Response,
    @Client() client: ClientContext,
  ): Promise<void> {
    const { token, session } = await this.passwordFlows.change(current, body, client);
    setSessionCookie(res, token, session.absoluteExpiresAt);
  }

  @AllowSessionStates('MFA_PENDING', 'MFA_ENROLLMENT', 'ACTIVE')
  @Post('logout')
  @HttpCode(HttpStatus.NO_CONTENT)
  async logout(
    @CurrentSession() current: ValidSession,
    @Res({ passthrough: true }) res: Response,
    @Client() client: ClientContext,
  ): Promise<void> {
    await this.auth.logout(current, client);
    clearSessionCookie(res);
  }

  /** Who am I + the CSRF token the client must echo in X-CSRF-Token. */
  @AllowSessionStates('MFA_PENDING', 'MFA_ENROLLMENT', 'ACTIVE')
  @Get('session')
  async session(@CurrentSession() current: ValidSession, @Res({ passthrough: true }) res: Response): Promise<SessionInfo> {
    res.setHeader('Cache-Control', 'no-store');
    const { user, session } = current;
    return {
      user: {
        id: user.id,
        username: user.username,
        displayName: user.displayName,
        email: user.email,
        systemRole: user.systemRole,
        mfaEnabled: await this.mfa.isEnabled(this.prisma, user.id),
        mfaRequired: this.mfa.requiredFor(user.systemRole),
        mfaAvailable: this.mfa.active,
        locale: isLocale(user.locale) ? user.locale : null,
      },
      session: {
        id: session.id,
        state: session.state,
        idleExpiresAt: session.idleExpiresAt.toISOString(),
        absoluteExpiresAt: session.absoluteExpiresAt.toISOString(),
      },
      csrfToken: this.sessions.csrfToken(current.token),
      features: { codeSearch: this.config.CODE_SEARCH_ENABLED },
    };
  }

  @Get('sessions')
  sessionsList(@CurrentSession() current: ValidSession): Promise<SessionListItem[]> {
    return this.auth.listSessions(current);
  }

  @Delete('sessions/:id')
  @HttpCode(HttpStatus.NO_CONTENT)
  async revokeSession(
    @CurrentSession() current: ValidSession,
    @Param('id', { schema: UuidParamSchema }) id: string,
    @Client() client: ClientContext,
  ): Promise<void> {
    if (!(await this.auth.revokeOwnSession(current, id, client))) throw new NotFoundException();
  }
}
