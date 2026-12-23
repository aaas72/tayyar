import type { CookieOptions, Response } from 'express';
import { SESSION_COOKIE } from './session.service.js';

/**
 * SECURITY §5.3: HttpOnly, Secure, SameSite=Lax, Path=/, no Domain (the
 * `__Host-` prefix requires exactly that). Browsers accept Secure cookies on
 * http://127.0.0.1 and http://localhost, so development keeps Secure on.
 */
const BASE: CookieOptions = { httpOnly: true, secure: true, sameSite: 'lax', path: '/' };

export function setSessionCookie(res: Response, token: string, expires: Date): void {
  res.cookie(SESSION_COOKIE, token, { ...BASE, expires });
}

export function clearSessionCookie(res: Response): void {
  res.clearCookie(SESSION_COOKIE, BASE);
}
