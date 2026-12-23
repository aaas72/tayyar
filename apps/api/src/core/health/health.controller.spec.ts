import { ServiceUnavailableException } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import { HealthLiveSchema, HealthReadySchema } from '@tayyar/shared';
import { PrismaService } from '../prisma/prisma.service.js';
import { HealthController } from './health.controller.js';

describe('HealthController', () => {
  const prisma = { isHealthy: vi.fn<() => Promise<boolean>>() };
  let controller: HealthController;

  beforeEach(async () => {
    prisma.isHealthy.mockReset();
    const moduleRef = await Test.createTestingModule({
      controllers: [HealthController],
      providers: [{ provide: PrismaService, useValue: prisma }],
    }).compile();
    controller = moduleRef.get(HealthController);
  });

  it('live reports ok without touching the database', () => {
    expect(HealthLiveSchema.parse(controller.live()).status).toBe('ok');
    expect(prisma.isHealthy).not.toHaveBeenCalled();
  });

  it('ready reports ok when the database is reachable', async () => {
    prisma.isHealthy.mockResolvedValue(true);
    const body = HealthReadySchema.parse(await controller.ready());
    expect(body).toMatchObject({ status: 'ok', database: 'up' });
  });

  it('ready throws 503 with a schema-valid body when the database is down', async () => {
    prisma.isHealthy.mockResolvedValue(false);
    const error = await controller.ready().catch((e: unknown) => e);
    expect(error).toBeInstanceOf(ServiceUnavailableException);
    const body = HealthReadySchema.parse((error as ServiceUnavailableException).getResponse());
    expect(body).toMatchObject({ status: 'error', database: 'down' });
  });

  it('the legacy /health route behaves like ready', async () => {
    prisma.isHealthy.mockResolvedValue(false);
    await expect(controller.check()).rejects.toBeInstanceOf(ServiceUnavailableException);
  });
});
