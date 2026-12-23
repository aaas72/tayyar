import { Controller, Get, Query } from '@nestjs/common';
import { MentionableQuerySchema, type Mentionable } from '@tayyar/shared';
import type { z } from 'zod';
import { PrismaService } from '../../core/prisma/prisma.service.js';
import { AllowPat, CurrentAuth, type AuthContext } from '../auth/auth.decorators.js';
import { CurrentGrant, RequirePermission, type ResourceGrant } from '../rbac/permission.guard.js';
import { RepositoryResolver, type ResolvedRepository } from '../repositories/repository.resolver.js';
import { MentionService } from './mention.service.js';

/** `@` suggestions (ADR-070 §9): only for readers of the repository; others get 404. */
@Controller('v1/repos')
export class MentionsController {
  constructor(
    private readonly prisma: PrismaService,
    private readonly mentions: MentionService,
  ) {}

  @Get(':namespace/:repo/mentionable')
  @AllowPat('api:read')
  @RequirePermission('repository.read', RepositoryResolver)
  mentionable(
    @CurrentGrant() grant: ResourceGrant<ResolvedRepository>,
    @CurrentAuth() auth: AuthContext,
    @Query({ schema: MentionableQuerySchema }) query: z.infer<typeof MentionableQuerySchema>,
  ): Promise<Mentionable[]> {
    return this.mentions.mentionable(this.prisma, grant, auth.user.id, query.q);
  }
}
