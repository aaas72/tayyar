import { Body, Controller, HttpCode, Param, Post } from '@nestjs/common';
import { ApplySuggestionsSchema, PullNumberParamSchema, type ApplySuggestionsResponse } from '@tayyar/shared';
import type { z } from 'zod';
import { Client, type ClientContext } from '../../core/http/client-context.js';
import { AllowPat, CurrentAuth, type AuthContext } from '../auth/auth.decorators.js';
import { CurrentGrant, RequirePermission, type ResourceGrant } from '../rbac/permission.guard.js';
import { RepositoryResolver, type ResolvedRepository } from '../repositories/repository.resolver.js';
import { SuggestionService } from './suggestion.service.js';

/** Applying code suggestions (ADR-072 §4–6): writing to the source branch, so repository.push. */
@Controller('v1/repos')
export class SuggestionsController {
  constructor(private readonly suggestions: SuggestionService) {}

  @Post(':namespace/:repo/pulls/:number/suggestions/apply')
  @HttpCode(201)
  @AllowPat('api:write')
  @RequirePermission('repository.push', RepositoryResolver)
  apply(
    @CurrentGrant() grant: ResourceGrant<ResolvedRepository>,
    @CurrentAuth() auth: AuthContext,
    @Param('number', { schema: PullNumberParamSchema }) number: number,
    @Body({ schema: ApplySuggestionsSchema }) body: z.infer<typeof ApplySuggestionsSchema>,
    @Client() client: ClientContext,
  ): Promise<ApplySuggestionsResponse> {
    return this.suggestions.apply(grant, auth, number, body, client);
  }
}
