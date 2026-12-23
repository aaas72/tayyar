import { Module } from '@nestjs/common';
import { GitModule } from '../git/git.module.js';
import { RbacModule } from '../rbac/rbac.module.js';
import { RepositoriesModule } from '../repositories/repositories.module.js';
import { WebEditModule } from '../web-edit/web-edit.module.js';
import { SuggestionsController } from './suggestions.controller.js';
import { SuggestionService } from './suggestion.service.js';

/**
 * Code suggestions (Phase 20, ADR-072 §8): above WebEdit, which commits and
 * already depends on PullRequests; reads and marks the pull request's line
 * comments directly, as the PR module's sub-layer for this one write.
 */
@Module({
  imports: [RbacModule, GitModule, RepositoriesModule, WebEditModule],
  controllers: [SuggestionsController],
  providers: [SuggestionService],
})
export class SuggestionsModule {}
