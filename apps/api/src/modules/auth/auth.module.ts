import { Module } from '@nestjs/common';
import { APP_GUARD } from '@nestjs/core';
import { ThrottlerGuard, ThrottlerModule } from '@nestjs/throttler';
import { AuthController } from './auth.controller.js';
import { AuthGuard } from './auth.guard.js';
import { AuthService } from './auth.service.js';
import { CredentialsService } from './credentials.service.js';
import { LoginAttemptsService } from './login-attempts.service.js';
import { MfaFlowService } from './mfa-flow.service.js';
import { MfaController } from './mfa.controller.js';
import { ForgotPasswordService } from './forgot-password.service.js';
import { MfaService } from './mfa.service.js';
import { PasswordFlowService } from './password-flow.service.js';
import { PasswordService } from './password.service.js';
import { PatController } from './pat.controller.js';
import { PatService } from './pat.service.js';
import { ResetTokenService } from './reset-token.service.js';
import { SessionService } from './session.service.js';

import { DeviceLinkController } from './device-link.controller.js';
import { DeviceLinkService } from './device-link.service.js';

@Module({
  imports: [
    // SECURITY §7: 300 requests per minute per client IP by default; routes
    // override it (login, MFA, reset). req.ip honours TRUSTED_PROXIES only.
    ThrottlerModule.forRoot([{ name: 'default', ttl: 60_000, limit: 300 }]),
  ],
  controllers: [AuthController, MfaController, PatController, DeviceLinkController],
  providers: [
    DeviceLinkService,
    PasswordService,
    SessionService,
    LoginAttemptsService,
    ResetTokenService,
    CredentialsService,
    AuthService,
    PasswordFlowService,
    ForgotPasswordService,
    MfaService,
    MfaFlowService,
    PatService,
    // Guard order: rate limit first, then authentication/authorization.
    { provide: APP_GUARD, useClass: ThrottlerGuard },
    { provide: APP_GUARD, useClass: AuthGuard },
  ],
  exports: [PasswordService, SessionService, ResetTokenService, CredentialsService, MfaService, PatService],
})
export class AuthModule {}
