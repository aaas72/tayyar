import request from 'supertest';
import type { User } from '../src/generated/prisma/client.js';
import { activeSession, as, cookie, createTestApp, createUser, ORIGIN, type TestApp } from './helpers/app.js';

/**
 * P9-11 regression: the Phase 9 routes keep the Phase 2 controls (SECURITY
 * §7). Writes need the session's CSRF token and an allowed Origin; public
 * writes need the Origin; admin routes refuse PATs; user text comes back as
 * JSON only, never as HTML.
 */
describe('Phase 9 security regression (e2e)', () => {
  let t: TestApp;
  let admin: User;
  let other: User;

  const WRITES: [method: 'post' | 'patch', path: string, body: object][] = [
    ['post', '/api/v1/admin/reconcile', {}],
    ['post', '/api/v1/admin/system/test-email', {}],
    ['post', '/api/v1/admin/audit-logs/verify', {}],
    ['patch', '/api/v1/user/preferences', { emailNotifications: false }],
  ];

  beforeAll(async () => {
    t = await createTestApp({ SCHEDULER_ENABLED: false, SMTP_HOST: 'mail.example.invalid', SMTP_PORT: 2525, SMTP_SECURITY: 'starttls', MAIL_FROM: 'git@example.invalid' });
    [admin, other] = await Promise.all([createUser(t, { role: 'ADMIN' }), createUser(t)]);
  });

  afterAll(async () => {
    await t.close();
  });

  it.each(WRITES)('%s %s: no CSRF token, a token of another session, a foreign or missing Origin → 403', async (method, path, body) => {
    const mine = await activeSession(t, admin);
    const theirs = await activeSession(t, other);
    const send = (headers: Record<string, string>) => {
      let r = request(t.http)[method](path).set('Cookie', cookie(mine.token));
      for (const [k, v] of Object.entries(headers)) r = r.set(k, v);
      return r.send(body);
    };
    expect((await send({ Origin: ORIGIN })).body).toMatchObject({ statusCode: 403, message: 'csrf_token_invalid' });
    expect((await send({ Origin: ORIGIN, 'X-CSRF-Token': theirs.csrf })).body).toMatchObject({ statusCode: 403, message: 'csrf_token_invalid' });
    expect((await send({ Origin: 'https://evil.example', 'X-CSRF-Token': mine.csrf })).body).toMatchObject({ statusCode: 403, message: 'origin_not_allowed' });
    expect((await send({ 'X-CSRF-Token': mine.csrf })).body).toMatchObject({ statusCode: 403, message: 'origin_not_allowed' });
    // Nothing happened.
    expect(await t.prisma.maintenanceRun.count({ where: { triggeredById: admin.id } })).toBe(0);
    expect(await t.prisma.emailOutbox.count({ where: { recipientId: admin.id } })).toBe(0);
  });

  it('forgot password (public) needs an allowed Origin', async () => {
    const forgot = (origin?: string) => {
      const r = request(t.http).post('/api/v1/auth/password/forgot');
      return (origin ? r.set('Origin', origin) : r).send({ login: other.username });
    };
    expect((await forgot('https://evil.example')).body).toMatchObject({ statusCode: 403, message: 'origin_not_allowed' });
    expect((await forgot()).body).toMatchObject({ statusCode: 403, message: 'origin_not_allowed' });
    expect(await t.prisma.passwordResetToken.count({ where: { userId: other.id } })).toBe(0);
  });

  it('admin routes refuse a personal access token, even with api:write', async () => {
    const s = as(t, await activeSession(t, admin));
    const { token } = (await s.post('/api/v1/auth/tokens', { name: 'p9', scopes: ['api:read', 'api:write'], expiresInDays: 1 }).expect(201)).body as { token: string };
    // the "new token" e-mail would sit due in the shared outbox and take email.e2e's one-shot SMTP refusal
    expect((await t.prisma.emailOutbox.deleteMany({ where: { recipientId: admin.id, template: 'credential_added', sentAt: null } })).count).toBe(1);
    for (const path of ['/api/v1/admin/system', '/api/v1/admin/projects', '/api/v1/admin/maintenance-runs', '/api/v1/admin/audit-logs']) {
      expect((await request(t.http).get(path).set('Authorization', `Bearer ${token}`)).status).toBe(401);
    }
    expect((await request(t.http).post('/api/v1/admin/reconcile').set('Authorization', `Bearer ${token}`).send({})).status).toBe(401);
  });

  it('API responses carry a CSP that allows nothing and are never cached; raw files keep their sandbox', async () => {
    const s = as(t, await activeSession(t, admin));
    for (const res of [await s.get('/api/v1/user').expect(200), await s.get('/api/v1/repos').expect(200), await request(t.http).get('/api/v1/nope').expect(404), await request(t.http).get('/api/health/live')]) {
      expect(res.headers['content-security-policy']).toBe("default-src 'none'; frame-ancestors 'none'; base-uri 'none'; form-action 'none'");
      expect(res.headers['cache-control']).toBe('no-store');
    }
    const slug = `csp-${Date.now().toString(36)}`;
    await s.post('/api/v1/projects', { slug, name: slug }).expect(201);
    await s.post(`/api/v1/repos/${slug}`, { slug: 'r', initReadme: true }).expect(201);
    const raw = await s.get(`/api/v1/repos/${slug}/r/raw/main/README.md`).expect(200);
    expect(raw.headers['content-security-policy']).toBe("sandbox; default-src 'none'");
  });

  it('user text in the admin project list comes back as JSON, never HTML', async () => {
    const s = as(t, await activeSession(t, admin));
    const slug = `xss-${Date.now().toString(36)}`;
    const name = '<img src=x onerror=alert(1)> "proje"';
    await s.post('/api/v1/projects', { slug, name, description: '<script>alert(1)</script>' }).expect(201);
    const res = await s.get(`/api/v1/admin/projects?q=${slug}`).expect(200);
    expect(res.headers['content-type']).toMatch(/^application\/json/);
    expect(res.body.items[0]).toMatchObject({ name, description: '<script>alert(1)</script>' });
  });
});
