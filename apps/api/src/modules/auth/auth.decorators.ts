import { createParamDecorator, SetMetadata, type ExecutionContext } from '@nestjs/common';
import type { Request } from 'express';
import type { PatScope } from '@tayyar/shared';
import type { SessionState, SystemRole } from '../../generated/prisma/client.js';
import type { AuditActor } from '../audit/audit.service.js';
import type { PatAuth } from './pat.service.js';
import type { ValidSession } from './session.service.js';

export const IS_PUBLIC = 'tayyar:auth:public';
export const ALLOWED_STATES = 'tayyar:auth:states';
export const REQUIRED_ROLES = 'tayyar:auth:roles';
export const PAT_SCOPE = 'tayyar:auth:pat';
export const GIT_TRANSPORT = 'tayyar:auth:git';

/**
 * No authentication. State-changing public routes (login, password reset)
 * still pass the Origin check.
 */
export const Public = () => SetMetadata(IS_PUBLIC, true);

/** Session states accepted besides the default ACTIVE-only rule. */
export const AllowSessionStates = (...states: SessionState[]) => SetMetadata(ALLOWED_STATES, states);

/** System roles allowed to call the route (403 otherwise). */
export const Roles = (...roles: SystemRole[]) => SetMetadata(REQUIRED_ROLES, roles);

/**
 * Opt-in: the route also accepts `Authorization: Bearer tyrp_…` with this
 * scope (write methods always need api:write). auth/* and admin/* never use
 * it (SECURITY §5.4), so a PAT cannot manage sessions, MFA, tokens or users.
 */
export const AllowPat = (scope: PatScope) => SetMetadata(PAT_SCOPE, scope);

/**
 * Git Smart HTTP controller (ADR-040 §4): authenticates Basic `user:PAT`
 * itself and never reads cookies, so the session, Origin and CSRF rules of
 * the global guard do not apply. Nothing else may use it.
 */
export const GitTransportAuth = () => SetMetadata(GIT_TRANSPORT, true);

export const PAGES_SITE = 'tayyar:auth:pagesSite';

/**
 * Pages site requests (ADR-066 §4, §5): they arrive on a site's own host,
 * where the app cookie never goes; the controller checks the site's own
 * login. Only GET/HEAD are served, so Origin and CSRF rules have nothing to
 * protect. Nothing else may use it.
 */
export const PagesSiteAuth = () => SetMetadata(PAGES_SITE, true);

export type AuthContext = ({ via: 'session' } & ValidSession) | ({ via: 'pat' } & PatAuth);

declare module 'express' {
  interface Request {
    auth?: AuthContext;
  }
}

/** `@CurrentAuth() auth: AuthContext` on authenticated routes. */
export const CurrentAuth = createParamDecorator((_data: unknown, ctx: ExecutionContext): AuthContext => {
  const auth = ctx.switchToHttp().getRequest<Request>().auth;
  if (!auth) throw new Error('CurrentAuth used on a route without authentication');
  return auth;
});

/** `@CurrentSession() s: ValidSession` on session-only routes. */
export const CurrentSession = createParamDecorator((_data: unknown, ctx: ExecutionContext): ValidSession => {
  const auth = ctx.switchToHttp().getRequest<Request>().auth;
  if (auth?.via !== 'session') throw new Error('CurrentSession used on a route without a session');
  return auth;
});

/** Audit actor of an authenticated request: the user, marked TOKEN when a PAT was used. */
export function auditActorOf(auth: AuthContext): AuditActor {
  return { type: auth.via === 'pat' ? 'TOKEN' : 'USER', id: auth.user.id, username: auth.user.username };
}

/** Id of the credential behind the request (session or PAT), for per-credential bookkeeping. */
export function credentialIdOf(auth: AuthContext): string {
  return auth.via === 'pat' ? auth.tokenId : auth.session.id;
}
