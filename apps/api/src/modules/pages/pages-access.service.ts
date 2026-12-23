import { ForbiddenException, Inject, Injectable, NotFoundException } from '@nestjs/common';
import {
  PAGES_AUTH_CODE_SECONDS,
  PAGES_CALLBACK_PATH,
  PAGES_SESSION_MAX_HOURS,
  pagesUrl,
  safePagesReturnPath,
  type PagesAuthQuery,
  type PagesAuthResponse,
} from '@tayyar/shared';
import { CLOCK, type Clock } from '../../core/clock/clock.js';
import { APP_CONFIG } from '../../core/config/config.module.js';
import type { AppConfig } from '../../core/config/env.js';
import { generateToken, sha256 } from '../../core/crypto/tokens.js';
import { PrismaService } from '../../core/prisma/prisma.service.js';
import type { Session, SystemRole, UserStatus } from '../../generated/prisma/client.js';
import type { AuthContext } from '../auth/auth.decorators.js';
import { decide } from '../rbac/access-policy.js';
import { AccessService } from '../rbac/access.service.js';
import { RepositoryResolver } from '../repositories/repository.resolver.js';
import { PagesStorage } from './pages-storage.js';

/** ADR-066 §4: a permission decision is reused for at most this long. */
export const PAGES_ACCESS_CACHE_MS = 15_000;
const CACHE_MAX = 10_000;

export interface PagesTarget {
  siteId: string;
  repositoryId: string;
  visibility: 'REPOSITORY' | 'INTERNAL';
  spa: boolean;
  buildId: string;
  root: string;
}

export type PagesCheck = { kind: 'ok'; target: PagesTarget } | { kind: 'login' } | { kind: 'forbidden' } | { kind: 'gone' };

type Decision = 'ok' | 'login' | 'forbidden';
type Viewer = { id: string; systemRole: SystemRole; status: UserStatus };

function sessionAlive(s: Pick<Session, 'revokedAt' | 'idleExpiresAt' | 'absoluteExpiresAt' | 'state'>, now: Date): boolean {
  return s.revokedAt === null && s.idleExpiresAt > now && s.absoluteExpiresAt > now && s.state === 'ACTIVE';
}

/**
 * Who may see a site (ADR-066 §3, §4). The app issues a one-time code for a
 * signed-in user with access; the site exchanges it for its own cookie,
 * tied to the app session. Every request checks that session, the user and
 * the current permission (cached for 15 s). Codes and cookies are stored
 * only as SHA-256 and never logged.
 */
@Injectable()
export class PagesAccessService {
  private readonly cache = new Map<string, { decision: Decision; until: number }>();

  constructor(
    private readonly prisma: PrismaService,
    private readonly access: AccessService,
    private readonly repositories: RepositoryResolver,
    private readonly storage: PagesStorage,
    @Inject(CLOCK) private readonly clock: Clock,
    @Inject(APP_CONFIG) private readonly config: AppConfig,
  ) {}

  /** The build a host serves, or null: no site, stopped, repository gone, preview not open or not built. */
  async target(label: string, preview: number | null): Promise<PagesTarget | null> {
    const site = await this.prisma.pagesSite.findUnique({
      where: { label },
      include: { repository: { select: { deletedAt: true, namespace: { select: { project: { select: { deletedAt: true } } } } } } },
    });
    if (!site || site.suspendedAt || site.repository.deletedAt || site.repository.namespace.project?.deletedAt) return null;
    let buildId = site.liveBuildId;
    if (preview !== null) {
      if (!site.previewsEnabled) return null;
      const row = await this.prisma.pagesPreview.findUnique({
        where: { siteId_number: { siteId: site.id, number: preview } },
        include: { pullRequest: { select: { state: true } } },
      });
      buildId = row && row.pullRequest.state === 'OPEN' ? row.buildId : null;
    }
    if (!buildId) return null;
    return { siteId: site.id, repositoryId: site.repositoryId, visibility: site.visibility, spa: site.spa, buildId, root: this.storage.buildDir(site.id, buildId) };
  }

  /**
   * Company-wide sites: every active user; previews and repository sites:
   * readers through membership only (the system-wide read of ADMIN/AUDITOR
   * needs a reason elsewhere and does not open sites).
   */
  async allowed(viewer: Viewer, target: Pick<PagesTarget, 'repositoryId' | 'visibility'>, preview: number | null): Promise<boolean> {
    if (viewer.status !== 'ACTIVE') return false;
    if (target.visibility === 'INTERNAL' && preview === null) return true;
    const resolved = await this.repositories.byId(target.repositoryId);
    if (!resolved) return false;
    const access = await this.access.resolve({ userId: viewer.id, systemRole: viewer.systemRole }, resolved.ctx);
    return decide(access, 'repository.read') === 'allow' && !access.viaSystemRole;
  }

  /** §4 step 2, in the app: a 60-second code for this site, this user and this app session. */
  async issueCode(auth: AuthContext, q: PagesAuthQuery): Promise<PagesAuthResponse> {
    if (!this.config.PAGES_DOMAIN) throw new NotFoundException('pages_disabled');
    if (auth.via !== 'session') throw new ForbiddenException('session_required');
    const preview = q.preview ?? null;
    const target = await this.target(q.site, preview);
    // One answer for "no such site" and "not yours" (SECURITY T7): labels can be
    // guessed from namespace and repository names, so a 403 would confirm a private repository.
    if (!target || !(await this.allowed(auth.user, target, preview))) throw new NotFoundException(preview === null ? 'pages_site_not_found' : 'pages_preview_not_found');
    const code = generateToken();
    const now = this.clock.now();
    await this.prisma.pagesAuthCode.create({
      data: {
        codeHash: sha256(code),
        siteId: target.siteId,
        preview,
        userId: auth.user.id,
        sessionId: auth.session.id,
        path: safePagesReturnPath(q.path),
        expiresAt: new Date(now.getTime() + PAGES_AUTH_CODE_SECONDS * 1000),
      },
    });
    const site = pagesUrl(this.config.PAGES_SCHEME, this.config.PAGES_DOMAIN, q.site, preview, this.config.PAGES_PORT ?? '');
    return { url: `${site}${PAGES_CALLBACK_PATH.slice(1)}?code=${encodeURIComponent(code)}` };
  }

  /** §4 step 3, on the site: the code becomes a site login. null = unknown, used, expired or for another site. */
  async redeem(code: string, label: string, preview: number | null): Promise<{ token: string; expiresAt: Date; path: string } | null> {
    if (!code || code.length > 128) return null;
    const now = this.clock.now();
    const codeHash = sha256(code);
    return this.prisma.$transaction(async (tx) => {
      const { count } = await tx.pagesAuthCode.updateMany({ where: { codeHash, usedAt: null, expiresAt: { gt: now } }, data: { usedAt: now } });
      if (count !== 1) return null;
      const row = await tx.pagesAuthCode.findUniqueOrThrow({
        where: { codeHash },
        include: { site: { select: { label: true } }, session: true, user: { select: { status: true } } },
      });
      if (row.site.label !== label || row.preview !== preview) return null;
      if (!sessionAlive(row.session, now) || row.user.status !== 'ACTIVE') return null;
      const token = generateToken();
      const expiresAt = new Date(Math.min(now.getTime() + PAGES_SESSION_MAX_HOURS * 3_600_000, row.session.absoluteExpiresAt.getTime()));
      await tx.pagesSession.create({ data: { tokenHash: sha256(token), siteId: row.siteId, preview, userId: row.userId, sessionId: row.sessionId, expiresAt } });
      return { token, expiresAt, path: row.path };
    });
  }

  /**
   * Every site request (§4 step 4). The login and permission decision is
   * reused for 15 s; which build is served is read every time, so a new
   * release shows at once.
   */
  async check(token: string | undefined, label: string, preview: number | null): Promise<PagesCheck> {
    if (!token || token.length > 128) return { kind: 'login' };
    const key = `${Buffer.from(sha256(token)).toString('hex')}:${label}:${preview ?? ''}`;
    const now = this.clock.now();
    const hit = this.cache.get(key);
    let decision: Decision;
    if (hit && hit.until > now.getTime()) decision = hit.decision;
    else {
      decision = await this.decide(token, label, preview, now);
      if (this.cache.size >= CACHE_MAX) this.cache.clear();
      this.cache.set(key, { decision, until: now.getTime() + PAGES_ACCESS_CACHE_MS });
    }
    if (decision === 'login') return { kind: 'login' };
    const target = await this.target(label, preview);
    if (!target) return { kind: 'gone' };
    return decision === 'ok' ? { kind: 'ok', target } : { kind: 'forbidden' };
  }

  private async decide(token: string, label: string, preview: number | null, now: Date): Promise<Decision> {
    const row = await this.prisma.pagesSession.findUnique({
      where: { tokenHash: sha256(token) },
      include: { site: { select: { label: true, repositoryId: true, visibility: true } }, session: true, user: { select: { id: true, systemRole: true, status: true } } },
    });
    if (!row || row.site.label !== label || row.preview !== preview || row.expiresAt <= now) return 'login';
    if (!sessionAlive(row.session, now) || row.user.status !== 'ACTIVE') return 'login';
    return (await this.allowed(row.user, row.site, preview)) ? 'ok' : 'forbidden';
  }
}
