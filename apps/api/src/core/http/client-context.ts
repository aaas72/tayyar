import { createParamDecorator, type ExecutionContext } from '@nestjs/common';
import { randomUUID } from 'node:crypto';
import type { NextFunction, Request, Response } from 'express';

/** Who is calling, as far as audit and rate limiting are concerned. */
export interface ClientContext {
  /** Client IP; X-Forwarded-For is honoured only from TRUSTED_PROXIES. */
  ip: string | null;
  userAgent: string | null;
  requestId: string;
}

declare module 'express' {
  interface Request {
    requestId?: string;
  }
}

const MAX_USER_AGENT = 512;

/** Assigns a fresh request id (never taken from the client) and echoes it. */
export function requestIdMiddleware(req: Request, res: Response, next: NextFunction): void {
  req.requestId = randomUUID();
  res.setHeader('X-Request-Id', req.requestId);
  next();
}

/**
 * API responses are data, never pages: a CSP that allows nothing, in case one
 * is ever opened as a document (P9-11, ZAP 10055). They are private, so no
 * cache keeps them either: on a shared computer file contents, diffs and
 * issue texts would otherwise stay in the browser's disk cache after logout.
 * Routes that serve files (raw content, archives, exports, git, Pages sites)
 * set their own headers on top of this.
 */
export const API_CSP = "default-src 'none'; frame-ancestors 'none'; base-uri 'none'; form-action 'none'";

export function apiSecurityHeaders(_req: Request, res: Response, next: NextFunction): void {
  res.setHeader('Content-Security-Policy', API_CSP);
  res.setHeader('Cache-Control', 'no-store');
  next();
}

export function clientContextOf(req: Request): ClientContext {
  const ua = req.get('user-agent');
  return {
    ip: req.ip ?? null,
    userAgent: ua ? ua.slice(0, MAX_USER_AGENT) : null,
    requestId: req.requestId ?? randomUUID(),
  };
}

/** `@Client() client: ClientContext` */
export const Client = createParamDecorator((_data: unknown, ctx: ExecutionContext): ClientContext =>
  clientContextOf(ctx.switchToHttp().getRequest<Request>()),
);
