import { Controller, Get, ServiceUnavailableException } from '@nestjs/common';
import type { HealthLive, HealthReady } from '@tayyar/shared';
import { PrismaService } from '../prisma/prisma.service.js';
import { Public } from '../../modules/auth/auth.decorators.js';

/**
 * - `live`: the process is up. Never touches the database, so a database
 *   outage does not make the container orchestrator restart the API.
 * - `ready`: the API can serve requests (database reachable). 503 otherwise.
 * - `health`: alias of `ready`, kept for backwards compatibility.
 *
 * Public: probes for Docker, Nginx and monitoring need no session (GET only).
 */
@Public()
@Controller('health')
export class HealthController {
  constructor(private readonly prisma: PrismaService) {}

  @Get('live')
  live(): HealthLive {
    return {
      status: 'ok',
      uptime: Math.round(process.uptime()),
      timestamp: new Date().toISOString(),
    };
  }

  @Get('ready')
  async ready(): Promise<HealthReady> {
    if (!(await this.prisma.isHealthy())) {
      const body: HealthReady = {
        status: 'error',
        database: 'down',
        timestamp: new Date().toISOString(),
      };
      throw new ServiceUnavailableException(body);
    }
    return {
      status: 'ok',
      database: 'up',
      uptime: Math.round(process.uptime()),
      timestamp: new Date().toISOString(),
    };
  }

  @Get()
  check(): Promise<HealthReady> {
    return this.ready();
  }
}
