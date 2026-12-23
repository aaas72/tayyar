import { Controller, Get, Query } from '@nestjs/common';
import { DirectoryQuerySchema, type DirectoryUser } from '@tayyar/shared';
import type { z } from 'zod';
import { PrismaService } from '../../core/prisma/prisma.service.js';
import { AllowPat } from '../auth/auth.decorators.js';

export const DIRECTORY_LIMIT = 20;

/**
 * Picking a user for a membership (Phase 3, P3-10): active users whose
 * username or display name starts with the query. Only public profile
 * fields: no email, role or status.
 */
@Controller('v1/users')
export class UserDirectoryController {
  constructor(private readonly prisma: PrismaService) {}

  @Get()
  @AllowPat('api:read')
  async search(@Query({ schema: DirectoryQuerySchema }) query: z.infer<typeof DirectoryQuerySchema>): Promise<DirectoryUser[]> {
    return this.prisma.user.findMany({
      where: {
        status: 'ACTIVE',
        OR: [
          { username: { startsWith: query.q.toLowerCase() } },
          { displayName: { startsWith: query.q, mode: 'insensitive' } },
        ],
      },
      select: { id: true, username: true, displayName: true },
      orderBy: { username: 'asc' },
      take: DIRECTORY_LIMIT,
    });
  }
}
