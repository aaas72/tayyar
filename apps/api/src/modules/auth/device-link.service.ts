import { BadRequestException, Inject, Injectable } from '@nestjs/common';
import { DEVICE_LINK_PATHS, DEVICE_LINK_TOKEN_DAYS, DEVICE_LINK_TTL_MINUTES, deviceTokenName, deviceTokenNames, isLocale, type DeviceLink, type Locale } from '@tayyar/shared';
import { CLOCK, type Clock } from '../../core/clock/clock.js';
import { APP_CONFIG } from '../../core/config/config.module.js';
import type { AppConfig } from '../../core/config/env.js';
import { generateToken, sha256 } from '../../core/crypto/tokens.js';
import type { ClientContext } from '../../core/http/client-context.js';
import { PrismaService } from '../../core/prisma/prisma.service.js';
import { AuditService } from '../audit/audit.service.js';
import { connectScript } from './device-link.script.js';
import { PatService } from './pat.service.js';
import type { ValidSession } from './session.service.js';

/** One answer for unknown, used and expired codes and for users who may not sign in (no oracle). */
export const INVALID_CODE = 'invalid_or_expired_code';
/** 18 random bytes = 24 base64url characters (DeviceLinkCodeSchema). */
const CODE_BYTES = 18;

/**
 * "Connect your computer" (ADR-080). A session issues a one-time code; the
 * script behind it exchanges the code, once, for a Git access token of that
 * computer. The password never reaches the terminal and MFA is whatever the
 * session already did.
 */
@Injectable()
export class DeviceLinkService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly pats: PatService,
    private readonly audit: AuditService,
    @Inject(APP_CONFIG) private readonly config: AppConfig,
    @Inject(CLOCK) private readonly clock: Clock,
  ) {}

  private get origin(): string {
    return this.config.APP_ORIGINS[0]!;
  }

  /** Issues a code; the user's earlier codes stop working. */
  async issue(current: ValidSession, client: ClientContext): Promise<DeviceLink> {
    const now = this.clock.now();
    const code = generateToken(CODE_BYTES);
    const expiresAt = new Date(now.getTime() + DEVICE_LINK_TTL_MINUTES * 60_000);
    await this.prisma.$transaction(async (tx) => {
      await tx.deviceLinkCode.deleteMany({ where: { userId: current.user.id } });
      await tx.deviceLinkCode.create({ data: { userId: current.user.id, codeHash: sha256(code), expiresAt, createdAt: now } });
      await this.audit.record(tx, {
        action: 'device_link.issued',
        actor: { type: 'USER', id: current.user.id, username: current.user.username },
        client,
        metadata: { expiresAt: expiresAt.toISOString() },
      });
    });
    const url = `${this.origin}${DEVICE_LINK_PATHS.connect}/${code}`;
    return { command: `curl -fsSL ${url} | sh`, url, expiresAt: expiresAt.toISOString() };
  }

  /**
   * The script for a code, in the language of the person who issued it
   * (ADR-084). Says nothing about whether the code is valid; the exchange
   * decides. The code is only looked up, never consumed; an unknown, used or
   * expired code gets the installation's default language.
   */
  async script(code: string): Promise<string> {
    return connectScript(this.origin, code, await this.issuerLocale(code));
  }

  private async issuerLocale(code: string): Promise<Locale> {
    const row = await this.prisma.deviceLinkCode.findFirst({
      where: { codeHash: sha256(code), usedAt: null, expiresAt: { gt: this.clock.now() } },
      select: { user: { select: { locale: true } } },
    });
    return isLocale(row?.user.locale) ? row.user.locale : this.config.TAYYAR_DEFAULT_LOCALE;
  }

  /**
   * Consumes the code atomically (a second use gets the same error) and
   * creates the token. A token of the same name (the same computer linked
   * again) is replaced. Returns four lines for the shell script: token, user
   * name, e-mail, display name.
   */
  async exchange(code: string, device: string, client: ClientContext): Promise<string> {
    const now = this.clock.now();
    return this.prisma.$transaction(async (tx) => {
      const codeHash = sha256(code);
      const { count } = await tx.deviceLinkCode.updateMany({ where: { codeHash, usedAt: null, expiresAt: { gt: now } }, data: { usedAt: now } });
      if (count !== 1) throw new BadRequestException(INVALID_CODE);
      const row = await tx.deviceLinkCode.findUniqueOrThrow({
        where: { codeHash },
        select: { user: { select: { id: true, username: true, email: true, displayName: true, status: true, passwordHash: true, locale: true } } },
      });
      const user = row.user;
      if (user.status !== 'ACTIVE' || user.passwordHash === null) throw new BadRequestException(INVALID_CODE);
      const name = deviceTokenName(device, isLocale(user.locale) ? user.locale : this.config.TAYYAR_DEFAULT_LOCALE);
      // the same computer's earlier token, whatever language it was named in
      const replaced = await tx.personalAccessToken.updateMany({ where: { userId: user.id, name: { in: deviceTokenNames(device) }, revokedAt: null }, data: { revokedAt: now } });
      const { token, pat } = await this.pats.createFor(tx, user, { name, scopes: ['repository:write'], expiresInDays: DEVICE_LINK_TOKEN_DAYS }, client);
      await this.audit.record(tx, {
        action: 'device_link.used',
        actor: { type: 'USER', id: user.id, username: user.username },
        target: { type: 'pat', id: pat.id },
        client,
        metadata: { device, replaced: replaced.count },
      });
      const line = (v: string) => v.replace(/[\r\n]+/g, ' ');
      return `${token}\n${user.username}\n${user.email}\n${line(user.displayName)}\n`;
    });
  }
}
