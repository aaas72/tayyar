import { HealthLiveSchema, HealthReadySchema } from '@tayyar/shared';
import request from 'supertest';
import { PrismaService } from '../src/core/prisma/prisma.service.js';
import { createTestApp, type TestApp } from './helpers/app.js';

// Runs against the real PostgreSQL from docker-compose (pnpm db:up).
describe('API (e2e)', () => {
  let t: TestApp;

  beforeAll(async () => {
    t = await createTestApp();
  });

  afterAll(async () => {
    await t.close();
  });

  it('GET /api/health/live returns ok', async () => {
    const res = await request(t.http).get('/api/health/live').expect(200);
    expect(HealthLiveSchema.parse(res.body).status).toBe('ok');
  });

  it('GET /api/health/ready returns ok with the database up', async () => {
    const res = await request(t.http).get('/api/health/ready').expect(200);
    expect(HealthReadySchema.parse(res.body)).toMatchObject({ status: 'ok', database: 'up' });
  });

  it('GET /api/health is an alias of ready', async () => {
    const res = await request(t.http).get('/api/health').expect(200);
    expect(res.body).toMatchObject({ status: 'ok', database: 'up' });
  });

  it('sets its own request id and hides the framework header', async () => {
    const res = await request(t.http)
      .get('/api/health/live')
      .set('X-Request-Id', 'attacker-chosen')
      .expect(200);
    expect(res.headers['x-request-id']).toMatch(/^[0-9a-f-]{36}$/);
    expect(res.headers['x-powered-by']).toBeUndefined();
  });

  it('Prisma can query the users table created by the migration', async () => {
    const prisma = t.app.get(PrismaService);
    await expect(prisma.user.count()).resolves.toBeTypeOf('number');
  });

  describe('with the database unreachable', () => {
    let down: TestApp;

    beforeAll(async () => {
      // Port 1 on loopback: nothing listens there, the connection is refused.
      down = await createTestApp({ DATABASE_URL: 'postgresql://nobody:x@127.0.0.1:1/none' });
    });

    afterAll(async () => {
      await down.close();
    });

    it('live stays 200', async () => {
      await request(down.http).get('/api/health/live').expect(200);
    });

    it('ready returns 503 with database down', async () => {
      const res = await request(down.http).get('/api/health/ready').expect(503);
      expect(HealthReadySchema.parse(res.body)).toMatchObject({ status: 'error', database: 'down' });
    });
  });
});
