import { ConflictException, Inject, Injectable } from '@nestjs/common';
import type { CreatePatRequest, CreatePatResponse, Pat, PatScope } from '@tayyar/shared';
import type { PersonalAccessToken } from '../../generated/prisma/client.js';
import { CLOCK, type Clock } from '../../core/clock/clock.js';
import { PAT_DISPLAY_LENGTH, generatePat, isWellFormedPat } from '../../core/crypto/pat-format.js';
import { sha256 } from '../../core/crypto/tokens.js';
import type { ClientContext } from '../../core/http/client-context.js';
import { PrismaService, type Db } from '../../core/prisma/prisma.service.js';
import { AuditService } from '../audit/audit.service.js';
import { EmailOutboxService } from '../email/email-outbox.service.js';
import type { SessionUser, ValidSession } from './session.service.js';

const DAY = 86_400_000;
/** Bound on live tokens per user. */
export const MAX_ACTIVE_PATS = 50;
const TOUCH_INTERVAL = 60_000;

/** X:write includes X:read within one family, never across (SECURITY §5.4, ADR-040 §3). */
export function scopeSatisfies(granted: readonly string[], required: PatScope): boolean {
  if (granted.includes(required)) return true;
  return required.endsWith(':read') && granted.includes(`${required.slice(0, -':read'.length)}:write`);
}

export function toPat(row: PersonalAccessToken): Pat {
  return {
    id: row.id,
    name: row.name,
    prefix: row.tokenPrefix,
    scopes: row.scopes as PatScope[],
    expiresAt: row.expiresAt.toISOString(),
    lastUsedAt: row.lastUsedAt?.toISOString() ?? null,
    createdAt: row.createdAt.toISOString(),
  };
}

export interface PatAuth {
  user: SessionUser;
  tokenId: string;
  scopes: string[];
}

@Injectable()
export class PatService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly audit: AuditService,
    private readonly outbox: EmailOutboxService,
    @Inject(CLOCK) private readonly clock: Clock,
  ) {}

  async create(current: ValidSession, input: CreatePatRequest, client: ClientContext): Promise<CreatePatResponse> {
    return this.prisma.$transaction((tx) => this.createFor(tx, current.user, input, client));
  }

  /** Creates a token for `user` in the caller's transaction (web form, and a linked computer: ADR-080). */
  async createFor(tx: Db, user: Pick<SessionUser, 'id' | 'username' | 'email'>, input: CreatePatRequest, client: ClientContext): Promise<CreatePatResponse> {
    const current = { user };
    const now = this.clock.now();
    {
      const live = await tx.personalAccessToken.count({
        where: { userId: current.user.id, revokedAt: null, expiresAt: { gt: now } },
      });
      if (live >= MAX_ACTIVE_PATS) throw new ConflictException('too_many_tokens');
      const token = generatePat();
      const row = await tx.personalAccessToken.create({
        data: {
          userId: current.user.id,
          name: input.name,
          tokenPrefix: token.slice(0, PAT_DISPLAY_LENGTH),
          tokenHash: sha256(token),
          scopes: input.scopes,
          createdAt: now,
          expiresAt: new Date(now.getTime() + input.expiresInDays * DAY),
        },
      });
      await this.audit.record(tx, {
        action: 'pat.created',
        actor: { type: 'USER', id: current.user.id, username: current.user.username },
        target: { type: 'pat', id: row.id },
        client,
        metadata: { name: row.name, prefix: row.tokenPrefix, scopes: row.scopes, expiresAt: row.expiresAt.toISOString() },
      });
      await this.outbox.enqueue(tx, {
        template: 'credential_added',
        to: current.user.email,
        recipientId: current.user.id,
        payload: { username: current.user.username, kind: 'pat', name: row.name },
      });
      return { token, pat: toPat(row) };
    }
  }

  async list(userId: string): Promise<Pat[]> {
    const rows = await this.prisma.personalAccessToken.findMany({
      where: { userId, revokedAt: null, expiresAt: { gt: this.clock.now() } },
      orderBy: { createdAt: 'desc' },
    });
    return rows.map(toPat);
  }

  /** Own tokens only; someone else's id behaves like an unknown one. */
  async revoke(current: ValidSession, id: string, client: ClientContext): Promise<boolean> {
    return this.prisma.$transaction(async (tx) => {
      const { count } = await tx.personalAccessToken.updateMany({
        where: { id, userId: current.user.id, revokedAt: null },
        data: { revokedAt: this.clock.now() },
      });
      if (count === 0) return false;
      await this.audit.record(tx, {
        action: 'pat.revoked',
        actor: { type: 'USER', id: current.user.id, username: current.user.username },
        target: { type: 'pat', id },
        client,
      });
      return true;
    });
  }

  /**
   * Bearer authentication. Null for malformed, unknown, revoked or expired
   * tokens and for users who are not ACTIVE (checked on every use).
   */
  async authenticate(token: string, client: ClientContext): Promise<PatAuth | null> {
    if (!isWellFormedPat(token)) return null;
    const row = await this.prisma.personalAccessToken.findUnique({
      where: { tokenHash: sha256(token) },
      include: {
        user: {
          select: { id: true, username: true, email: true, displayName: true, locale: true, systemRole: true, status: true, passwordHash: true },
        },
      },
    });
    const now = this.clock.now();
    if (!row || row.revokedAt || row.expiresAt <= now || row.user.status !== 'ACTIVE') return null;
    await this.touch(row, client, now);
    return { user: row.user, tokenId: row.id, scopes: row.scopes };
  }

  /** last_used_* at most once a minute; the first use is audited (SECURITY §8). */
  private async touch(row: PersonalAccessToken & { user: SessionUser }, client: ClientContext, now: Date) {
    if (row.lastUsedAt && now.getTime() - row.lastUsedAt.getTime() < TOUCH_INTERVAL) return;
    await this.prisma.$transaction(async (tx) => {
      const { count } = await tx.personalAccessToken.updateMany({
        where: { id: row.id, lastUsedAt: row.lastUsedAt },
        data: { lastUsedAt: now, lastUsedIp: client.ip },
      });
      if (count === 1 && row.lastUsedAt === null) {
        await this.audit.record(tx, {
          action: 'pat.used',
          actor: { type: 'TOKEN', id: row.user.id, username: row.user.username },
          target: { type: 'pat', id: row.id },
          client,
          metadata: { first: true },
        });
      }
    });
  }
}
