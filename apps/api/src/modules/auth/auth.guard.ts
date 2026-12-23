import {
  ForbiddenException,
  Inject,
  Injectable,
  UnauthorizedException,
  type CanActivate,
  type ExecutionContext,
} from '@nestjs/common';
import { Reflector } from '@nestjs/core';
import type { Request } from 'express';
import type { PatScope } from '@tayyar/shared';
import type { SessionState, SystemRole } from '../../generated/prisma/client.js';
import { APP_CONFIG } from '../../core/config/config.module.js';
import type { AppConfig } from '../../core/config/env.js';
import { clientContextOf } from '../../core/http/client-context.js';
import { readCookie } from '../../core/http/cookies.js';
import { ALLOWED_STATES, GIT_TRANSPORT, IS_PUBLIC, PAGES_SITE, PAT_SCOPE, REQUIRED_ROLES } from './auth.decorators.js';
import { PatService, scopeSatisfies } from './pat.service.js';
import { SESSION_COOKIE, SessionService } from './session.service.js';

const SAFE_METHODS = new Set(['GET', 'HEAD', 'OPTIONS']);
export const CSRF_HEADER = 'x-csrf-token';

/**
 * Global guard, deny by default (SECURITY_ARCHITECTURE §4, §5.3, §5.4, §7):
 *
 * Git Smart HTTP routes (@GitTransportAuth) authenticate themselves.
 *
 * PAT (`Authorization: Bearer`, non-public routes): the route must opt in
 * with @AllowPat (else 401), the token must be valid (401) and carry the
 * scope (403; write methods need api:write). No cookie is involved, so
 * Origin and CSRF checks do not apply. Roles still apply.
 *
 * Session:
 * 1. Unsafe methods: Origin (or Referer) must be one of APP_ORIGINS, also on
 *    public routes like login.
 * 2. Public routes stop here.
 * 3. A valid session cookie is required: 401.
 * 4. Session requests with unsafe methods need the CSRF header: 403.
 * 5. Session state must be allowed (default ACTIVE only): 403.
 * 6. Required system roles: 403.
 */
@Injectable()
export class AuthGuard implements CanActivate {
  private readonly origins: ReadonlySet<string>;
  private readonly mfaActive: boolean;

  constructor(
    private readonly reflector: Reflector,
    private readonly sessions: SessionService,
    private readonly pats: PatService,
    @Inject(APP_CONFIG) config: AppConfig,
  ) {
    this.origins = new Set(config.APP_ORIGINS.map((o) => o.toLowerCase()));
    this.mfaActive = config.MFA_ENABLED;
  }

  async canActivate(context: ExecutionContext): Promise<boolean> {
    if (context.getType() !== 'http') return false;
    const req = context.switchToHttp().getRequest<Request>();
    const targets = [context.getHandler(), context.getClass()];
    // Git clients: Basic PAT checked by GitHttpController itself (ADR-040 §4).
    if (this.reflector.getAllAndOverride<boolean>(GIT_TRANSPORT, targets)) return true;
    // Pages sites: their own login on their own host (ADR-066 §4).
    if (this.reflector.getAllAndOverride<boolean>(PAGES_SITE, targets)) return true;
    const isPublic = this.reflector.getAllAndOverride<boolean>(IS_PUBLIC, targets) ?? false;
    const unsafe = !SAFE_METHODS.has(req.method);
    const roles = this.reflector.getAllAndOverride<SystemRole[]>(REQUIRED_ROLES, targets);

    const bearer = /^Bearer\s+(\S+)$/i.exec(req.get('authorization') ?? '')?.[1];
    if (bearer !== undefined && !isPublic) {
      const declared = this.reflector.getAllAndOverride<PatScope>(PAT_SCOPE, targets);
      if (!declared) throw new UnauthorizedException('pat_not_allowed');
      const pat = await this.pats.authenticate(bearer, clientContextOf(req));
      if (!pat) throw new UnauthorizedException('invalid_token');
      if (!scopeSatisfies(pat.scopes, unsafe ? 'api:write' : declared)) throw new ForbiddenException('insufficient_scope');
      if (roles && !roles.includes(pat.user.systemRole)) throw new ForbiddenException('insufficient_role');
      req.auth = { via: 'pat', ...pat };
      return true;
    }

    if (unsafe && !this.originAllowed(req)) throw new ForbiddenException('origin_not_allowed');
    if (isPublic) return true;

    const valid = await this.sessions.validate(readCookie(req.headers.cookie, SESSION_COOKIE));
    if (!valid) throw new UnauthorizedException('authentication_required');

    if (unsafe && !this.sessions.verifyCsrf(valid.token, req.get(CSRF_HEADER))) {
      throw new ForbiddenException('csrf_token_invalid');
    }

    // A session left half-way through MFA from before it was switched off (ADR-061): sign in again.
    if (!this.mfaActive && valid.session.state !== 'ACTIVE') throw new UnauthorizedException('authentication_required');

    const states = this.reflector.getAllAndOverride<SessionState[]>(ALLOWED_STATES, targets) ?? ['ACTIVE'];
    if (!states.includes(valid.session.state)) {
      throw new ForbiddenException(valid.session.state === 'MFA_ENROLLMENT' ? 'mfa_enrollment_required' : 'mfa_required');
    }

    if (roles && !roles.includes(valid.user.systemRole)) throw new ForbiddenException('insufficient_role');

    req.auth = { via: 'session', ...valid };
    return true;
  }

  /** Origin, else the origin of Referer; neither present means rejected. */
  private originAllowed(req: Request): boolean {
    const origin = req.get('origin');
    if (origin) return this.origins.has(origin.toLowerCase());
    const referer = req.get('referer');
    if (!referer) return false;
    try {
      return this.origins.has(new URL(referer).origin.toLowerCase());
    } catch {
      return false;
    }
  }
}
