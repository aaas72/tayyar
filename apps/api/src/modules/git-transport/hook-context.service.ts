import { createHmac, randomBytes, timingSafeEqual } from 'node:crypto';
import { Inject, Injectable } from '@nestjs/common';
import { CLOCK, type Clock } from '../../core/clock/clock.js';
import { APP_CONFIG } from '../../core/config/config.module.js';
import type { AppConfig } from '../../core/config/env.js';
import type { Transport, TransportPrincipal } from './git-access.service.js';

/** ADR-040 §6: long enough for a large push to reach pre-receive. */
export const HOOK_TOKEN_TTL_MS = 60 * 60 * 1000;

export interface HookClaims {
  repositoryId: string;
  userId: string;
  credential: TransportPrincipal['credential'];
  transport: Transport;
  /** expiry, epoch ms */
  exp: number;
}

const b64 = (buf: Buffer) => buf.toString('base64url');
const urlOf = (host: string, port: number) => `http://${host.includes(':') ? `[${host}]` : host}:${port}`;

/**
 * Hook tokens (GIT_ENGINE §9, ADR-040 §6): HMAC-SHA256 over the claims with
 * a key that exists only in this process's memory. A token names one
 * repository and one user; the internal hook endpoints accept nothing else.
 */
@Injectable()
export class HookContextService {
  private readonly key = randomBytes(32);
  private internal: string;

  constructor(
    @Inject(APP_CONFIG) config: AppConfig,
    @Inject(CLOCK) private readonly clock: Clock,
  ) {
    this.internal = urlOf(config.API_INTERNAL_HOST, config.API_INTERNAL_PORT);
  }

  /** Base URL hooks call; set by startInternalApp once the listener is bound. */
  get internalUrl(): string {
    return this.internal;
  }

  useInternalAddress(host: string, port: number): void {
    this.internal = urlOf(host, port);
  }

  issue(repositoryId: string, principal: TransportPrincipal, transport: Transport): string {
    const claims: HookClaims = {
      repositoryId,
      userId: principal.user.id,
      credential: principal.credential,
      transport,
      exp: this.clock.now().getTime() + HOOK_TOKEN_TTL_MS,
    };
    const body = b64(Buffer.from(JSON.stringify(claims), 'utf8'));
    return `${body}.${b64(this.sign(body))}`;
  }

  /** Claims of a valid, unexpired token; null otherwise. */
  verify(token: unknown): HookClaims | null {
    if (typeof token !== 'string' || token.length > 2048) return null;
    const [body, mac, extra] = token.split('.');
    if (!body || !mac || extra !== undefined) return null;
    const given = Buffer.from(mac, 'base64url');
    const expected = this.sign(body);
    if (given.length !== expected.length || !timingSafeEqual(given, expected)) return null;
    let claims: HookClaims;
    try {
      claims = JSON.parse(Buffer.from(body, 'base64url').toString('utf8')) as HookClaims;
    } catch {
      return null;
    }
    if (typeof claims.exp !== 'number' || claims.exp <= this.clock.now().getTime()) return null;
    return claims;
  }

  /** Environment for receive-pack started by the API (HTTPS push). */
  environment(repositoryId: string, principal: TransportPrincipal, transport: Transport): Record<string, string> {
    return { TAYYAR_HOOK_TOKEN: this.issue(repositoryId, principal, transport), TAYYAR_INTERNAL_API: this.internalUrl };
  }

  private sign(body: string): Buffer {
    return createHmac('sha256', this.key).update(body).digest();
  }
}
