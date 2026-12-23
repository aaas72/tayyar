import { RequestMethod, StandardSchemaValidationPipe } from '@nestjs/common';
import type { NestExpressApplication } from '@nestjs/platform-express';
import { APP_CONFIG } from './core/config/config.module.js';
import type { AppConfig } from './core/config/env.js';
import { apiSecurityHeaders, requestIdMiddleware } from './core/http/client-context.js';
import { commitBodyLimit, webCommitBody } from './modules/web-edit/web-commit-body.js';

/**
 * HTTP setup shared by main.ts and the e2e tests, so tests exercise exactly
 * what runs in production.
 */
export function configureApp(app: NestExpressApplication): void {
  const config = app.get<AppConfig>(APP_CONFIG);
  // Git Smart HTTP lives outside /api (ADR-032): /git/<ns>/<repo>.git/…
  // Pages sites (ADR-066 §5): Nginx maps a site's host to /_pages/<label>/…
  app.setGlobalPrefix('api', {
    exclude: [
      { path: 'git/{*path}', method: RequestMethod.ALL },
      { path: '_pages/{*path}', method: RequestMethod.ALL },
    ],
  });
  app.disable('x-powered-by');
  // req.ip honours X-Forwarded-For only from these proxies (SECURITY §7).
  app.set('trust proxy', [...config.TRUSTED_PROXIES]);
  app.use(requestIdMiddleware);
  app.use(apiSecurityHeaders);
  // The browser commit route reads larger bodies than the default parser (ADR-067 §8).
  app.use(webCommitBody(commitBodyLimit(config.WEB_COMMIT_MAX_BYTES)));
  // zod schemas on @Body({ schema }) / @Param / @Query (ADR-022).
  app.useGlobalPipes(new StandardSchemaValidationPipe());
  app.enableShutdownHooks();
}
