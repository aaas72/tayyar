import { All, Controller, Inject, Logger, Param, Req, Res } from '@nestjs/common';
import { PAGES_CALLBACK_PATH, PAGES_COOKIE, pagesHostLabel, parsePagesHost, safePagesReturnPath, type Locale } from '@tayyar/shared';
import type { Request, Response } from 'express';
import { createHash } from 'node:crypto';
import { createReadStream } from 'node:fs';
import { pipeline } from 'node:stream/promises';
import { APP_CONFIG } from '../../core/config/config.module.js';
import type { AppConfig } from '../../core/config/env.js';
import { readCookie } from '../../core/http/cookies.js';
import { PagesSiteAuth } from '../auth/auth.decorators.js';
import { NoResourcePermission } from '../rbac/permission.guard.js';
import { isHtml, pagesContentType, resolvePagesPath } from './pages-files.js';
import { PagesAccessService } from './pages-access.service.js';

const WHY = 'Pages site: its own login (pages_sessions) and AccessPolicy per request (ADR-066 §4)';

/** Headers of every site response (ADR-066 §5). The app's CSP does not apply to sites. */
const SITE_HEADERS = {
  'Content-Security-Policy': "frame-ancestors 'self'",
  'X-Content-Type-Options': 'nosniff',
  'X-Robots-Tag': 'noindex',
  'Referrer-Policy': 'strict-origin-when-cross-origin',
} as const;

const PAGE = (lang: Locale, title: string, body: string) =>
  `<!doctype html><html lang="${lang}"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>${title}</title></head><body><h1>${title}</h1><p>${body}</p></body></html>`;

type SitePage = 'noSite' | 'readOnly' | 'forbidden' | 'gone' | 'badAddress' | 'noPage' | 'badLogin';

/**
 * The platform's own pages on a site host (ADR-084), in the installation's
 * language: the visitor's account is not known on most of them, and the
 * app's language cookie does not reach the site's domain.
 */
export const SITE_PAGES: Record<Locale, Record<SitePage, [title: string, body: string]>> = {
  tr: {
    noSite: ['Sayfa bulunamadı', 'Bu adreste bir site yok.'],
    readOnly: ['İzin verilmeyen istek', 'Siteler yalnızca okunur.'],
    forbidden: ['Erişim yok', 'Bu siteyi görme yetkiniz yok. Repo yöneticisinden erişim isteyebilirsiniz.'],
    gone: ['Site yayında değil', 'Bu site kapatılmış, durdurulmuş veya henüz yayınlanmamış.'],
    badAddress: ['Geçersiz adres', 'Bu adres okunamadı.'],
    noPage: ['Sayfa bulunamadı', 'Bu sitede böyle bir sayfa yok.'],
    badLogin: ['Giriş bağlantısı geçersiz', 'Bağlantı kullanılmış veya süresi dolmuş. Siteyi yeniden açın.'],
  },
  en: {
    noSite: ['Page not found', 'There is no site at this address.'],
    readOnly: ['Request not allowed', 'Sites are read-only.'],
    forbidden: ['No access', 'You are not allowed to see this site. You can ask a repository admin for access.'],
    gone: ['Site not published', 'This site was turned off, stopped or has not been published yet.'],
    badAddress: ['Invalid address', 'This address could not be read.'],
    noPage: ['Page not found', 'This site has no such page.'],
    badLogin: ['Sign-in link is invalid', 'The link was used or has expired. Open the site again.'],
  },
};

/**
 * Serves published sites (ADR-066 §4, §5; PHASE_15 plan P15-06, P15-07).
 * Nginx sends `<label>[--pr-<n>].<PAGES_DOMAIN>` here as
 * `/_pages/<host label>/<path>`; the Host header must say the same. No
 * app cookie, no JSON, no code or cookie value in any log.
 */
@Controller('_pages')
@PagesSiteAuth()
export class PagesSiteController {
  private readonly logger = new Logger('PagesSite');

  constructor(
    private readonly access: PagesAccessService,
    @Inject(APP_CONFIG) private readonly config: AppConfig,
  ) {}

  @All(':host{/*path}')
  @NoResourcePermission(WHY)
  async serve(@Req() req: Request, @Res() res: Response, @Param('host') hostLabel: string): Promise<void> {
    res.set(SITE_HEADERS);
    const host = parsePagesHost(req.get('host') ?? '', this.config.PAGES_DOMAIN ?? '');
    if (!host || pagesHostLabel(host.label, host.preview) !== hostLabel) return this.page(res, 404, 'noSite');
    if (req.method !== 'GET' && req.method !== 'HEAD') {
      res.set('Allow', 'GET, HEAD');
      return this.page(res, 405, 'readOnly');
    }
    const url = req.originalUrl;
    const prefix = `/_pages/${hostLabel}`;
    const rest = url.slice(prefix.length) || '/';
    const q = rest.indexOf('?');
    const path = q === -1 ? rest : rest.slice(0, q);
    const query = q === -1 ? '' : rest.slice(q);

    if (path === PAGES_CALLBACK_PATH) return this.callback(req, res, host.label, host.preview);

    const check = await this.access.check(readCookie(req.headers.cookie, PAGES_COOKIE), host.label, host.preview);
    if (check.kind === 'login') return this.toLogin(res, host.label, host.preview, path + query);
    if (check.kind === 'forbidden') return this.page(res, 403, 'forbidden');
    if (check.kind === 'gone') return this.page(res, 404, 'gone');

    const found = await resolvePagesPath(check.target.root, path, query, check.target.spa);
    if (found.kind === 'bad') return this.page(res, 400, 'badAddress');
    if (found.kind === 'redirect') {
      res.set('Cache-Control', 'private, no-cache');
      return void res.redirect(301, found.location);
    }
    if (found.kind === 'missing') return this.page(res, 404, 'noPage');

    const rel = found.file.slice(check.target.root.length);
    const etag = `"${createHash('sha256').update(`${check.target.buildId}:${rel}`).digest('base64url').slice(0, 27)}"`;
    res.set({
      'Content-Type': pagesContentType(found.file),
      'Cache-Control': isHtml(found.file) ? 'private, no-cache' : 'private, max-age=300',
      ETag: etag,
    });
    if (found.status === 200 && req.get('if-none-match') === etag) return void res.status(304).end();
    res.status(found.status).set('Content-Length', String(found.size));
    if (req.method === 'HEAD') return void res.end();
    try {
      await pipeline(createReadStream(found.file), res);
    } catch (error) {
      // the reader went away or the build was removed under us; nothing to send any more
      this.logger.warn(`pages file stream ended: ${(error as Error).name}`);
      res.destroy();
    }
  }

  /** §4 step 3: the one-time code becomes this site's cookie. */
  private async callback(req: Request, res: Response, label: string, preview: number | null): Promise<void> {
    res.set({ 'Referrer-Policy': 'no-referrer', 'Cache-Control': 'no-store' });
    const code = typeof req.query.code === 'string' ? req.query.code : '';
    const login = await this.access.redeem(code, label, preview);
    if (!login) return this.page(res, 400, 'badLogin');
    res.cookie(PAGES_COOKIE, login.token, { httpOnly: true, secure: true, sameSite: 'lax', path: '/', expires: login.expiresAt });
    res.redirect(302, login.path);
  }

  /** §4 step 1: to the app, which checks the login and permission and comes back with a code. */
  private toLogin(res: Response, label: string, preview: number | null, path: string): void {
    const app = this.config.APP_PUBLIC_URL ?? this.config.APP_ORIGINS[0]!;
    const params = new URLSearchParams({ site: label, ...(preview !== null ? { preview: String(preview) } : {}), path: safePagesReturnPath(path) });
    res.set({ 'Referrer-Policy': 'no-referrer', 'Cache-Control': 'no-store' });
    res.redirect(302, `${app}/pages-auth?${params.toString()}`);
  }

  private page(res: Response, status: number, which: SitePage): void {
    const locale = this.config.TAYYAR_DEFAULT_LOCALE;
    const [title, body] = SITE_PAGES[locale][which];
    res.status(status).set({ 'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': 'no-store' }).send(PAGE(locale, title, body));
  }
}
