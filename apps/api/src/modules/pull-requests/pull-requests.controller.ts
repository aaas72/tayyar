import { Body, Controller, Delete, Get, HttpCode, HttpStatus, Param, Patch, Post, Put, Query, UseInterceptors } from '@nestjs/common';
import { MentionsInterceptor } from '../mentions/mentions.interceptor.js';
import {
  CommentBodySchema,
  CreatePullRequestSchema,
  DismissReviewSchema,
  ResolveThreadSchema,
  SubmitReviewSchema,
  MergePullRequestSchema,
  PullListQuerySchema,
  PullNumberParamSchema,
  SetReviewersSchema,
  UpdatePullRequestSchema,
  UuidParamSchema,
  type PullComment,
  type PullLineComment,
  type PullReview,
  type PullReviewer,
  type PullThread,
  type PullThreadList,
  type PullTimeline,
  type PullCommits,
  type PullFiles,
  type PullCodeOwners,
  type PullRequestDetail,
  type PullRequestList,
} from '@tayyar/shared';
import type { z } from 'zod';
import { Client, type ClientContext } from '../../core/http/client-context.js';
import { AllowPat, CurrentAuth, type AuthContext } from '../auth/auth.decorators.js';
import { CurrentGrant, RequirePermission, type ResourceGrant } from '../rbac/permission.guard.js';
import { RepositoryResolver, type ResolvedRepository } from '../repositories/repository.resolver.js';
import { PullConversationService } from './pull-conversation.service.js';
import { PullMergeService } from './pull-merge.service.js';
import { PullRequestsService } from './pull-requests.service.js';
import { PullReviewsService } from './pull-reviews.service.js';

type Grant = ResourceGrant<ResolvedRepository>;

/**
 * Pull requests (Phase 6, ADR-042). Reading needs repository.read; writes
 * that depend on who wrote the pull request (edit, close, reopen) pass the
 * guard with repository.read and are decided in the service (§8).
 */
@Controller('v1/repos')
// fills `mentions` of every text in the response with existing users only (ADR-070 §8)
@UseInterceptors(MentionsInterceptor)
export class PullRequestsController {
  constructor(
    private readonly pulls: PullRequestsService,
    private readonly merges: PullMergeService,
    private readonly conversation: PullConversationService,
    private readonly reviews: PullReviewsService,
  ) {}

  @Get(':namespace/:repo/pulls')
  @AllowPat('api:read')
  @RequirePermission('repository.read', RepositoryResolver)
  list(@CurrentGrant() grant: Grant, @Query({ schema: PullListQuerySchema }) q: z.infer<typeof PullListQuerySchema>): Promise<PullRequestList> {
    return this.pulls.list(grant, q.state, q.page);
  }

  @Post(':namespace/:repo/pulls')
  @AllowPat('api:write')
  @RequirePermission('pull_request.create', RepositoryResolver)
  create(
    @CurrentGrant() grant: Grant,
    @CurrentAuth() auth: AuthContext,
    @Body({ schema: CreatePullRequestSchema }) body: z.infer<typeof CreatePullRequestSchema>,
    @Client() client: ClientContext,
  ): Promise<PullRequestDetail> {
    return this.pulls.create(grant, auth, body, client);
  }

  @Get(':namespace/:repo/pulls/:number')
  @AllowPat('api:read')
  @RequirePermission('repository.read', RepositoryResolver)
  detail(
    @CurrentGrant() grant: Grant,
    @CurrentAuth() auth: AuthContext,
    @Param('number', { schema: PullNumberParamSchema }) number: number,
  ): Promise<PullRequestDetail> {
    return this.pulls.detail(grant, auth, number);
  }

  @Patch(':namespace/:repo/pulls/:number')
  @AllowPat('api:write')
  @RequirePermission('repository.read', RepositoryResolver)
  update(
    @CurrentGrant() grant: Grant,
    @CurrentAuth() auth: AuthContext,
    @Param('number', { schema: PullNumberParamSchema }) number: number,
    @Body({ schema: UpdatePullRequestSchema }) body: z.infer<typeof UpdatePullRequestSchema>,
    @Client() client: ClientContext,
  ): Promise<PullRequestDetail> {
    return this.pulls.update(grant, auth, number, body, client);
  }

  @Post(':namespace/:repo/pulls/:number/close')
  @HttpCode(HttpStatus.OK)
  @AllowPat('api:write')
  @RequirePermission('repository.read', RepositoryResolver)
  close(
    @CurrentGrant() grant: Grant,
    @CurrentAuth() auth: AuthContext,
    @Param('number', { schema: PullNumberParamSchema }) number: number,
    @Client() client: ClientContext,
  ): Promise<PullRequestDetail> {
    return this.pulls.close(grant, auth, number, client);
  }

  @Post(':namespace/:repo/pulls/:number/reopen')
  @HttpCode(HttpStatus.OK)
  @AllowPat('api:write')
  @RequirePermission('repository.read', RepositoryResolver)
  reopen(
    @CurrentGrant() grant: Grant,
    @CurrentAuth() auth: AuthContext,
    @Param('number', { schema: PullNumberParamSchema }) number: number,
    @Client() client: ClientContext,
  ): Promise<PullRequestDetail> {
    return this.pulls.reopen(grant, auth, number, client);
  }

  /** Merge commit or squash (ADR-042 §7): 409 head_changed, target_changed, merge_conflict (with the paths). */
  @Post(':namespace/:repo/pulls/:number/merge')
  @HttpCode(HttpStatus.OK)
  @AllowPat('api:write')
  @RequirePermission('pull_request.merge', RepositoryResolver)
  async merge(
    @CurrentGrant() grant: Grant,
    @CurrentAuth() auth: AuthContext,
    @Param('number', { schema: PullNumberParamSchema }) number: number,
    @Body({ schema: MergePullRequestSchema }) body: z.infer<typeof MergePullRequestSchema>,
    @Client() client: ClientContext,
  ): Promise<PullRequestDetail> {
    await this.merges.merge(grant, auth, number, body, client);
    return this.pulls.detail(grant, auth, number);
  }

  @Get(':namespace/:repo/pulls/:number/commits')
  @AllowPat('api:read')
  @RequirePermission('repository.read', RepositoryResolver)
  commits(@CurrentGrant() grant: Grant, @Param('number', { schema: PullNumberParamSchema }) number: number): Promise<PullCommits> {
    return this.pulls.commits(grant, number);
  }

  @Get(':namespace/:repo/pulls/:number/files')
  @AllowPat('api:read')
  @RequirePermission('repository.read', RepositoryResolver)
  files(@CurrentGrant() grant: Grant, @Param('number', { schema: PullNumberParamSchema }) number: number): Promise<PullFiles> {
    return this.pulls.files(grant, number);
  }

  /** Owners of the changed files, from the target branch's CODEOWNERS (ADR-073 §7–8). */
  @Get(':namespace/:repo/pulls/:number/code-owners')
  @AllowPat('api:read')
  @RequirePermission('repository.read', RepositoryResolver)
  codeOwners(@CurrentGrant() grant: Grant, @Param('number', { schema: PullNumberParamSchema }) number: number): Promise<PullCodeOwners> {
    return this.merges.codeOwnersOf(grant, number);
  }

  /** Events and comments, oldest first (ADR-042 §5). */
  @Get(':namespace/:repo/pulls/:number/timeline')
  @AllowPat('api:read')
  @RequirePermission('repository.read', RepositoryResolver)
  timeline(
    @CurrentGrant() grant: Grant,
    @CurrentAuth() auth: AuthContext,
    @Param('number', { schema: PullNumberParamSchema }) number: number,
  ): Promise<PullTimeline> {
    return this.conversation.timeline(grant, auth, number);
  }

  /**
   * The whole reviewer list (ADR-042 §9, ADR-043 §8): 422 reviewer_not_found,
   * reviewer_not_allowed, reviewer_is_author; 403 required_reviewer_change.
   */
  @Put(':namespace/:repo/pulls/:number/reviewers')
  @AllowPat('api:write')
  @RequirePermission('pull_request.create', RepositoryResolver)
  setReviewers(
    @CurrentGrant() grant: Grant,
    @CurrentAuth() auth: AuthContext,
    @Param('number', { schema: PullNumberParamSchema }) number: number,
    @Body({ schema: SetReviewersSchema }) body: z.infer<typeof SetReviewersSchema>,
    @Client() client: ClientContext,
  ): Promise<PullReviewer[]> {
    return this.conversation.setReviewers(grant, auth, number, body, client);
  }

  @Post(':namespace/:repo/pulls/:number/comments')
  @AllowPat('api:write')
  @RequirePermission('comment.create', RepositoryResolver)
  addComment(
    @CurrentGrant() grant: Grant,
    @CurrentAuth() auth: AuthContext,
    @Param('number', { schema: PullNumberParamSchema }) number: number,
    @Body({ schema: CommentBodySchema }) body: z.infer<typeof CommentBodySchema>,
  ): Promise<PullComment> {
    return this.conversation.addComment(grant, auth, number, body.body);
  }

  /** Author only (decided in the service). */
  @Patch(':namespace/:repo/pulls/:number/comments/:id')
  @AllowPat('api:write')
  @RequirePermission('repository.read', RepositoryResolver)
  editComment(
    @CurrentGrant() grant: Grant,
    @CurrentAuth() auth: AuthContext,
    @Param('number', { schema: PullNumberParamSchema }) number: number,
    @Param('id', { schema: UuidParamSchema }) id: string,
    @Body({ schema: CommentBodySchema }) body: z.infer<typeof CommentBodySchema>,
  ): Promise<PullComment> {
    return this.conversation.editComment(grant, auth, number, id, body.body);
  }

  /** Author or repository.settings (decided in the service). */
  @Delete(':namespace/:repo/pulls/:number/comments/:id')
  @HttpCode(HttpStatus.NO_CONTENT)
  @AllowPat('api:write')
  @RequirePermission('repository.read', RepositoryResolver)
  deleteComment(
    @CurrentGrant() grant: Grant,
    @CurrentAuth() auth: AuthContext,
    @Param('number', { schema: PullNumberParamSchema }) number: number,
    @Param('id', { schema: UuidParamSchema }) id: string,
    @Client() client: ClientContext,
  ): Promise<void> {
    return this.conversation.deleteComment(grant, auth, number, id, client);
  }

  // --- reviews and line comments (ADR-043) --------------------------------------

  /** approve / request_changes need review.approve (decided in the service); comment needs comment.create. */
  @Post(':namespace/:repo/pulls/:number/reviews')
  @AllowPat('api:write')
  @RequirePermission('comment.create', RepositoryResolver)
  submitReview(
    @CurrentGrant() grant: Grant,
    @CurrentAuth() auth: AuthContext,
    @Param('number', { schema: PullNumberParamSchema }) number: number,
    @Body({ schema: SubmitReviewSchema }) body: z.infer<typeof SubmitReviewSchema>,
    @Client() client: ClientContext,
  ): Promise<PullReview> {
    return this.reviews.submit(grant, auth, number, body, client);
  }

  @Post(':namespace/:repo/pulls/:number/reviews/:id/dismiss')
  @HttpCode(HttpStatus.OK)
  @AllowPat('api:write')
  @RequirePermission('repository.settings', RepositoryResolver)
  dismissReview(
    @CurrentGrant() grant: Grant,
    @CurrentAuth() auth: AuthContext,
    @Param('number', { schema: PullNumberParamSchema }) number: number,
    @Param('id', { schema: UuidParamSchema }) id: string,
    @Body({ schema: DismissReviewSchema }) body: z.infer<typeof DismissReviewSchema>,
    @Client() client: ClientContext,
  ): Promise<PullReview> {
    return this.reviews.dismiss(grant, auth, number, id, body.message, client);
  }

  @Get(':namespace/:repo/pulls/:number/threads')
  @AllowPat('api:read')
  @RequirePermission('repository.read', RepositoryResolver)
  async threads(
    @CurrentGrant() grant: Grant,
    @CurrentAuth() auth: AuthContext,
    @Param('number', { schema: PullNumberParamSchema }) number: number,
  ): Promise<PullThreadList> {
    return { threads: await this.reviews.threads(grant, auth, number) };
  }

  @Post(':namespace/:repo/pulls/:number/threads/:id/replies')
  @AllowPat('api:write')
  @RequirePermission('comment.create', RepositoryResolver)
  reply(
    @CurrentGrant() grant: Grant,
    @CurrentAuth() auth: AuthContext,
    @Param('number', { schema: PullNumberParamSchema }) number: number,
    @Param('id', { schema: UuidParamSchema }) id: string,
    @Body({ schema: CommentBodySchema }) body: z.infer<typeof CommentBodySchema>,
  ): Promise<PullThread> {
    return this.reviews.reply(grant, auth, number, id, body.body);
  }

  /** The pull request author, the thread author or pull_request.create (decided in the service). */
  @Put(':namespace/:repo/pulls/:number/threads/:id/resolution')
  @AllowPat('api:write')
  @RequirePermission('repository.read', RepositoryResolver)
  resolve(
    @CurrentGrant() grant: Grant,
    @CurrentAuth() auth: AuthContext,
    @Param('number', { schema: PullNumberParamSchema }) number: number,
    @Param('id', { schema: UuidParamSchema }) id: string,
    @Body({ schema: ResolveThreadSchema }) body: z.infer<typeof ResolveThreadSchema>,
  ): Promise<PullThread> {
    return this.reviews.resolve(grant, auth, number, id, body.resolved);
  }

  /** Author only (decided in the service). */
  @Patch(':namespace/:repo/pulls/:number/review-comments/:id')
  @AllowPat('api:write')
  @RequirePermission('repository.read', RepositoryResolver)
  editLineComment(
    @CurrentGrant() grant: Grant,
    @CurrentAuth() auth: AuthContext,
    @Param('number', { schema: PullNumberParamSchema }) number: number,
    @Param('id', { schema: UuidParamSchema }) id: string,
    @Body({ schema: CommentBodySchema }) body: z.infer<typeof CommentBodySchema>,
  ): Promise<PullLineComment> {
    return this.reviews.editLineComment(grant, auth, number, id, body.body);
  }

  /** Author or repository.settings (decided in the service). */
  @Delete(':namespace/:repo/pulls/:number/review-comments/:id')
  @HttpCode(HttpStatus.NO_CONTENT)
  @AllowPat('api:write')
  @RequirePermission('repository.read', RepositoryResolver)
  deleteLineComment(
    @CurrentGrant() grant: Grant,
    @CurrentAuth() auth: AuthContext,
    @Param('number', { schema: PullNumberParamSchema }) number: number,
    @Param('id', { schema: UuidParamSchema }) id: string,
    @Client() client: ClientContext,
  ): Promise<void> {
    return this.reviews.deleteLineComment(grant, auth, number, id, client);
  }
}
