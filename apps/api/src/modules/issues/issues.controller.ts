import { Body, Controller, Delete, Get, HttpCode, HttpStatus, Param, Patch, Post, Put, Query, UseInterceptors } from '@nestjs/common';
import { MentionsInterceptor } from '../mentions/mentions.interceptor.js';
import {
  CloseIssueSchema,
  CommentBodySchema,
  CreateIssueSchema,
  CreateLabelSchema,
  IssueListQuerySchema,
  PullNumberParamSchema,
  SetIssueAssigneesSchema,
  SetIssueLabelsSchema,
  UpdateIssueSchema,
  UpdateLabelSchema,
  UserIssuesQuerySchema,
  UuidParamSchema,
  type IssueComment,
  type IssueDetail,
  type IssueList,
  type IssueTimeline,
  type Label,
  type LabelList,
  type UserIssueList,
} from '@tayyar/shared';
import type { z } from 'zod';
import { Client, type ClientContext } from '../../core/http/client-context.js';
import { AllowPat, CurrentAuth, CurrentSession, type AuthContext } from '../auth/auth.decorators.js';
import type { ValidSession } from '../auth/session.service.js';
import { CurrentGrant, RequirePermission } from '../rbac/permission.guard.js';
import { RepositoryResolver } from '../repositories/repository.resolver.js';
import type { Grant } from './issue-support.js';
import { IssueCommentsService } from './issue-comments.service.js';
import { IssuesService } from './issues.service.js';
import { LabelsService } from './labels.service.js';
import { UserIssuesService } from './user-issues.service.js';

const NumberParam = { schema: PullNumberParamSchema };

/**
 * Issues and labels (Phase 11, ADR-058). Reading needs repository.read;
 * writes that depend on the author (edit, close, reopen, comment edit and
 * delete) pass the guard with repository.read and are decided in the
 * service (§3).
 */
@Controller('v1/repos')
// fills `mentions` of every text in the response with existing users only (ADR-070 §8)
@UseInterceptors(MentionsInterceptor)
export class IssuesController {
  constructor(
    private readonly issues: IssuesService,
    private readonly comments: IssueCommentsService,
    private readonly labels: LabelsService,
  ) {}

  @Get(':namespace/:repo/issues')
  @AllowPat('api:read')
  @RequirePermission('repository.read', RepositoryResolver)
  list(@CurrentGrant() grant: Grant, @Query({ schema: IssueListQuerySchema }) q: z.infer<typeof IssueListQuerySchema>): Promise<IssueList> {
    return this.issues.list(grant, q);
  }

  /** 429 issue_rate_limited past 30 issues and comments a minute (ADR-058 §11). */
  @Post(':namespace/:repo/issues')
  @AllowPat('api:write')
  @RequirePermission('issue.create', RepositoryResolver)
  create(
    @CurrentGrant() grant: Grant,
    @CurrentAuth() auth: AuthContext,
    @Body({ schema: CreateIssueSchema }) body: z.infer<typeof CreateIssueSchema>,
    @Client() client: ClientContext,
  ): Promise<IssueDetail> {
    return this.issues.create(grant, auth, body, client);
  }

  /** 404 with `redirect: "pull"` when the number is a pull request. */
  @Get(':namespace/:repo/issues/:number')
  @AllowPat('api:read')
  @RequirePermission('repository.read', RepositoryResolver)
  detail(@CurrentGrant() grant: Grant, @CurrentAuth() auth: AuthContext, @Param('number', NumberParam) number: number): Promise<IssueDetail> {
    return this.issues.detail(grant, auth, number);
  }

  /** Author (issue.create) or issue.triage (decided in the service). */
  @Patch(':namespace/:repo/issues/:number')
  @AllowPat('api:write')
  @RequirePermission('repository.read', RepositoryResolver)
  update(
    @CurrentGrant() grant: Grant,
    @CurrentAuth() auth: AuthContext,
    @Param('number', NumberParam) number: number,
    @Body({ schema: UpdateIssueSchema }) body: z.infer<typeof UpdateIssueSchema>,
    @Client() client: ClientContext,
  ): Promise<IssueDetail> {
    return this.issues.update(grant, auth, number, body, client);
  }

  @Post(':namespace/:repo/issues/:number/close')
  @HttpCode(HttpStatus.OK)
  @AllowPat('api:write')
  @RequirePermission('repository.read', RepositoryResolver)
  close(
    @CurrentGrant() grant: Grant,
    @CurrentAuth() auth: AuthContext,
    @Param('number', NumberParam) number: number,
    @Body({ schema: CloseIssueSchema }) body: z.infer<typeof CloseIssueSchema>,
    @Client() client: ClientContext,
  ): Promise<IssueDetail> {
    return this.issues.close(grant, auth, number, body.closeReason, client);
  }

  @Post(':namespace/:repo/issues/:number/reopen')
  @HttpCode(HttpStatus.OK)
  @AllowPat('api:write')
  @RequirePermission('repository.read', RepositoryResolver)
  reopen(@CurrentGrant() grant: Grant, @CurrentAuth() auth: AuthContext, @Param('number', NumberParam) number: number, @Client() client: ClientContext): Promise<IssueDetail> {
    return this.issues.reopen(grant, auth, number, client);
  }

  /** The whole label list; 422 label_not_found. */
  @Put(':namespace/:repo/issues/:number/labels')
  @AllowPat('api:write')
  @RequirePermission('issue.triage', RepositoryResolver)
  setLabels(
    @CurrentGrant() grant: Grant,
    @CurrentAuth() auth: AuthContext,
    @Param('number', NumberParam) number: number,
    @Body({ schema: SetIssueLabelsSchema }) body: z.infer<typeof SetIssueLabelsSchema>,
  ): Promise<IssueDetail> {
    return this.issues.setLabels(grant, auth, number, body.labels);
  }

  /** The whole assignee list; 422 assignee_not_allowed. */
  @Put(':namespace/:repo/issues/:number/assignees')
  @AllowPat('api:write')
  @RequirePermission('issue.triage', RepositoryResolver)
  setAssignees(
    @CurrentGrant() grant: Grant,
    @CurrentAuth() auth: AuthContext,
    @Param('number', NumberParam) number: number,
    @Body({ schema: SetIssueAssigneesSchema }) body: z.infer<typeof SetIssueAssigneesSchema>,
  ): Promise<IssueDetail> {
    return this.issues.setAssignees(grant, auth, number, body.usernames);
  }

  /** Events and comments, oldest first (ADR-058 §7). */
  @Get(':namespace/:repo/issues/:number/timeline')
  @AllowPat('api:read')
  @RequirePermission('repository.read', RepositoryResolver)
  timeline(@CurrentGrant() grant: Grant, @CurrentAuth() auth: AuthContext, @Param('number', NumberParam) number: number): Promise<IssueTimeline> {
    return this.comments.timeline(grant, auth, number);
  }

  @Post(':namespace/:repo/issues/:number/comments')
  @AllowPat('api:write')
  @RequirePermission('comment.create', RepositoryResolver)
  addComment(
    @CurrentGrant() grant: Grant,
    @CurrentAuth() auth: AuthContext,
    @Param('number', NumberParam) number: number,
    @Body({ schema: CommentBodySchema }) body: z.infer<typeof CommentBodySchema>,
  ): Promise<IssueComment> {
    return this.comments.add(grant, auth, number, body.body);
  }

  /** Author only (decided in the service). */
  @Patch(':namespace/:repo/issues/:number/comments/:id')
  @AllowPat('api:write')
  @RequirePermission('repository.read', RepositoryResolver)
  editComment(
    @CurrentGrant() grant: Grant,
    @CurrentAuth() auth: AuthContext,
    @Param('number', NumberParam) number: number,
    @Param('id', { schema: UuidParamSchema }) id: string,
    @Body({ schema: CommentBodySchema }) body: z.infer<typeof CommentBodySchema>,
  ): Promise<IssueComment> {
    return this.comments.edit(grant, auth, number, id, body.body);
  }

  /** Author or repository.settings (decided in the service). */
  @Delete(':namespace/:repo/issues/:number/comments/:id')
  @HttpCode(HttpStatus.NO_CONTENT)
  @AllowPat('api:write')
  @RequirePermission('repository.read', RepositoryResolver)
  deleteComment(
    @CurrentGrant() grant: Grant,
    @CurrentAuth() auth: AuthContext,
    @Param('number', NumberParam) number: number,
    @Param('id', { schema: UuidParamSchema }) id: string,
    @Client() client: ClientContext,
  ): Promise<void> {
    return this.comments.delete(grant, auth, number, id, client);
  }

  // --- labels (ADR-058 §4) ---------------------------------------------------------

  @Get(':namespace/:repo/labels')
  @AllowPat('api:read')
  @RequirePermission('repository.read', RepositoryResolver)
  listLabels(@CurrentGrant() grant: Grant): Promise<LabelList> {
    return this.labels.list(grant);
  }

  /** 409 label_exists (names ignore case). */
  @Post(':namespace/:repo/labels')
  @AllowPat('api:write')
  @RequirePermission('repository.settings', RepositoryResolver)
  createLabel(
    @CurrentGrant() grant: Grant,
    @CurrentAuth() auth: AuthContext,
    @Body({ schema: CreateLabelSchema }) body: z.infer<typeof CreateLabelSchema>,
    @Client() client: ClientContext,
  ): Promise<Label> {
    return this.labels.create(grant, auth, body, client);
  }

  /** "Önerilen etiketleri ekle": the ones not there yet. */
  @Post(':namespace/:repo/labels/suggested')
  @HttpCode(HttpStatus.OK)
  @AllowPat('api:write')
  @RequirePermission('repository.settings', RepositoryResolver)
  addSuggested(@CurrentGrant() grant: Grant, @CurrentAuth() auth: AuthContext, @Client() client: ClientContext): Promise<LabelList> {
    return this.labels.addSuggested(grant, auth, client);
  }

  @Patch(':namespace/:repo/labels/:id')
  @AllowPat('api:write')
  @RequirePermission('repository.settings', RepositoryResolver)
  updateLabel(
    @CurrentGrant() grant: Grant,
    @CurrentAuth() auth: AuthContext,
    @Param('id', { schema: UuidParamSchema }) id: string,
    @Body({ schema: UpdateLabelSchema }) body: z.infer<typeof UpdateLabelSchema>,
    @Client() client: ClientContext,
  ): Promise<Label> {
    return this.labels.update(grant, auth, id, body, client);
  }

  @Delete(':namespace/:repo/labels/:id')
  @HttpCode(HttpStatus.NO_CONTENT)
  @AllowPat('api:write')
  @RequirePermission('repository.settings', RepositoryResolver)
  deleteLabel(@CurrentGrant() grant: Grant, @CurrentAuth() auth: AuthContext, @Param('id', { schema: UuidParamSchema }) id: string, @Client() client: ClientContext): Promise<void> {
    return this.labels.delete(grant, auth, id, client);
  }
}

/** The caller's issues across repositories (dashboard); session only, like notifications. */
@Controller('v1/user/issues')
export class UserIssuesController {
  constructor(private readonly issues: UserIssuesService) {}

  @Get()
  list(@CurrentSession() current: ValidSession, @Query({ schema: UserIssuesQuerySchema }) q: z.infer<typeof UserIssuesQuerySchema>): Promise<UserIssueList> {
    return this.issues.list({ userId: current.user.id, systemRole: current.user.systemRole }, q.filter, q.state, q.page);
  }
}
