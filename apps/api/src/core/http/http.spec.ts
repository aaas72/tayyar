import type { NextFunction, Request, Response } from 'express';
import { clientContextOf, requestIdMiddleware } from './client-context.js';
import { readCookie } from './cookies.js';

describe('readCookie', () => {
  it('finds a cookie among others', () => {
    expect(readCookie('a=1; __Host-tayyar_session=abc; b=2', '__Host-tayyar_session')).toBe('abc');
  });

  it('returns the first occurrence and ignores similar names', () => {
    expect(readCookie('x_session=evil; session=one; session=two', 'session')).toBe('one');
  });

  it('treats missing, empty and malformed values as absent', () => {
    expect(readCookie(undefined, 'session')).toBeUndefined();
    expect(readCookie('', 'session')).toBeUndefined();
    expect(readCookie('session=', 'session')).toBeUndefined();
    expect(readCookie('session', 'session')).toBeUndefined();
  });
});

describe('request context', () => {
  const fakeReq = (headers: Record<string, string>, ip?: string) =>
    ({ ip, get: (name: string) => headers[name.toLowerCase()] }) as unknown as Request;

  it('ignores a client-supplied request id and sets its own', () => {
    const req = fakeReq({ 'x-request-id': 'attacker-chosen' }) as Request & { requestId?: string };
    const headers: Record<string, string> = {};
    const res = { setHeader: (k: string, v: string) => (headers[k] = v) } as unknown as Response;
    const next = vi.fn() as NextFunction;
    requestIdMiddleware(req, res, next);
    expect(req.requestId).toMatch(/^[0-9a-f-]{36}$/);
    expect(headers['X-Request-Id']).toBe(req.requestId);
    expect(next).toHaveBeenCalledOnce();
  });

  it('truncates long user agents', () => {
    const ctx = clientContextOf(fakeReq({ 'user-agent': 'x'.repeat(2000) }, '10.0.0.1'));
    expect(ctx.userAgent).toHaveLength(512);
    expect(ctx.ip).toBe('10.0.0.1');
  });
});
