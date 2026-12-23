import { randomBytes, randomInt } from 'node:crypto';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { INestApplication, LoggerService } from '@nestjs/common';
import type { NestExpressApplication } from '@nestjs/platform-express';
import { Test } from '@nestjs/testing';
import request from 'supertest';
import type { App } from 'supertest/types.js';
import { AppModule } from '../../src/app.module.js';
import { configureApp } from '../../src/app.setup.js';
import { startInternalApp } from '../../src/internal/internal-app.js';
import { CLOCK, type Clock } from '../../src/core/clock/clock.js';
import { APP_CONFIG } from '../../src/core/config/config.module.js';
import { loadConfig, type AppConfig } from '../../src/core/config/env.js';
import { loadRootEnv } from '../../src/core/config/load-env.js';
import { PrismaService } from '../../src/core/prisma/prisma.service.js';
import type { SystemRole, User, UserStatus } from '../../src/generated/prisma/client.js';
import { PasswordService } from '../../src/modules/auth/password.service.js';
import { SESSION_COOKIE, SessionService } from '../../src/modules/auth/session.service.js';

/** First entry of APP_ORIGINS in .env / .env.example. */
export const ORIGIN = 'http://127.0.0.1:3000';

/** Real time plus an offset the test can move forward. */
export class TestClock implements Clock {
  offsetMs = 0;
  now(): Date {
    return new Date(Date.now() + this.offsetMs);
  }
  advance(ms: number): void {
    this.offsetMs += ms;
  }
}

export interface TestApp {
  app: INestApplication<App>;
  /** Internal listener (hooks, git-ssh), when created with { internal: true } */
  internal: INestApplication | null;
  http: App;
  prisma: PrismaService;
  clock: TestClock;
  /** Fresh GIT_STORAGE_ROOT for this app, removed on close() */
  gitRoot: string;
  close(): Promise<void>;
}

/** The production HTTP setup (configureApp) with optional config overrides. */
export async function createTestApp(
  config: Partial<AppConfig> = {},
  logger: LoggerService | false = false,
  opts: { internal?: boolean } = {},
): Promise<TestApp> {
  loadRootEnv();
  const clock = new TestClock();
  // Each app gets its own Git storage, never the developer's GIT_STORAGE_ROOT.
  const gitRoot = config.GIT_STORAGE_ROOT ?? mkdtempSync(join(tmpdir(), 'tayyar-e2e-git-'));
  // MFA_ENABLED/MFA_ENFORCE: off by default (ADR-061) or in the developer's .env (ADR-052); tests start
  // from MFA on and enforced, suites that test the switch pass their own values.
  // CODE_SEARCH_ENABLED: off unless a suite turns it on. Every app shares the test database but has its
  // own Git storage: an app indexing another app's repository would find no disk and mark it failed.
  // DEPENDENCY_SCAN_ENABLED, ADVISORY_SYNC_ENABLED: the same, and no download from the internet.
  const moduleRef = await Test.createTestingModule({ imports: [AppModule] })
    .overrideProvider(APP_CONFIG)
    .useValue(Object.freeze({ ...loadConfig(), GIT_STORAGE_ROOT: gitRoot, MFA_ENABLED: true, MFA_ENFORCE: true, CODE_SEARCH_ENABLED: false, DEPENDENCY_SCAN_ENABLED: false, ADVISORY_SYNC_ENABLED: false, ...config }))
    .overrideProvider(CLOCK)
    .useValue(clock)
    .compile();
  const app = moduleRef.createNestApplication<NestExpressApplication>({ logger });
  configureApp(app);
  await app.init();
  const nest = app as unknown as INestApplication<App>;
  // Port 0: the listener reports the real port to the hook context.
  const internal = opts.internal ? await startInternalApp(nest, 0) : null;
  const testApp: TestApp = {
    app: nest,
    internal,
    http: nest.getHttpServer(),
    prisma: app.get(PrismaService),
    clock,
    gitRoot,
    close: async () => {
      await testApp.internal?.close();
      await app.close();
      if (!config.GIT_STORAGE_ROOT) rmSync(gitRoot, { recursive: true, force: true });
    },
  };
  return testApp;
}

/** A random client IP per test, so per-IP rate limits do not interfere. */
export function randomIp(): string {
  return `10.${randomInt(256)}.${randomInt(256)}.${randomInt(1, 255)}`;
}

export const PASSWORD = 'mavi bisiklet sabah yedide';

export async function createUser(
  t: TestApp,
  opts: { role?: SystemRole; status?: UserStatus; password?: string | null } = {},
): Promise<User> {
  const suffix = randomBytes(4).toString('hex');
  const password = opts.password === undefined ? PASSWORD : opts.password;
  return t.prisma.user.create({
    data: {
      username: `t-${suffix}`,
      email: `t-${suffix}@example.invalid`,
      displayName: `Test ${suffix}`,
      systemRole: opts.role ?? 'USER',
      status: opts.status ?? 'ACTIVE',
      passwordHash: password === null ? null : await t.app.get(PasswordService).hash(password),
    },
  });
}

/** Extracts the session token from a Set-Cookie header. */
export function sessionToken(res: request.Response): string | undefined {
  const cookies = ([] as string[]).concat(res.headers['set-cookie'] ?? []);
  const cookie = cookies.find((c) => c.startsWith(`${SESSION_COOKIE}=`));
  const value = cookie?.split(';')[0]?.slice(SESSION_COOKIE.length + 1);
  return value ? value : undefined;
}

export const cookie = (token: string) => `${SESSION_COOKIE}=${token}`;

export function login(t: TestApp, loginName: string, password = PASSWORD, ip = randomIp()) {
  return request(t.http)
    .post('/api/v1/auth/login')
    .set('Origin', ORIGIN)
    .set('X-Forwarded-For', ip)
    .send({ login: loginName, password });
}

/** Logs in and returns the token plus the CSRF token of the new session. */
export async function signIn(t: TestApp, user: Pick<User, 'username'>, password = PASSWORD) {
  const res = await login(t, user.username, password).expect(200);
  const token = sessionToken(res)!;
  const info = await request(t.http).get('/api/v1/auth/session').set('Cookie', cookie(token)).expect(200);
  return { token, csrf: info.body.csrfToken as string, status: res.body.status as string };
}

/**
 * An ACTIVE session created directly, skipping the MFA step. For testing
 * authorization of ADMIN/AUDITOR routes in isolation; the MFA login flow
 * itself is covered in mfa.e2e-spec.ts.
 */
export async function activeSession(t: TestApp, user: Pick<User, 'id' | 'systemRole'>) {
  const sessions = t.app.get(SessionService);
  const { token } = await sessions.create(t.prisma, user, 'ACTIVE', { ip: null, userAgent: 'e2e', requestId: 'e2e' });
  return { token, csrf: sessions.csrfToken(token) };
}

/** Authenticated request helpers bound to one session. */
export function as(t: TestApp, s: { token: string; csrf: string }) {
  const withAuth = (r: request.Test) => r.set('Cookie', cookie(s.token)).set('Origin', ORIGIN).set('X-CSRF-Token', s.csrf);
  return {
    get: (path: string) => request(t.http).get(path).set('Cookie', cookie(s.token)),
    post: (path: string, body?: object) => withAuth(request(t.http).post(path)).send(body ?? {}),
    patch: (path: string, body?: object) => withAuth(request(t.http).patch(path)).send(body ?? {}),
    put: (path: string, body?: object) => withAuth(request(t.http).put(path)).send(body ?? {}),
    delete: (path: string, body?: object) => withAuth(request(t.http).delete(path)).send(body ?? {}),
  };
}

/** null: the link went by e-mail instead (ADR-053). */
export function tokenFromLink(url: string | null): string {
  if (url === null) throw new Error('the link was e-mailed, not shown');
  const token = new URL(url).hash.replace(/^#token=/, '');
  if (!token) throw new Error('link without token');
  return token;
}

export function completeReset(t: TestApp, token: string, newPassword: string, ip = randomIp()) {
  return request(t.http)
    .post('/api/v1/auth/password/reset')
    .set('Origin', ORIGIN)
    .set('X-Forwarded-For', ip)
    .send({ token, newPassword });
}
