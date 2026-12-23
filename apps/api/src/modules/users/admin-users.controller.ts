import { Body, Controller, Delete, Get, HttpCode, HttpStatus, Param, Post, Query } from '@nestjs/common';
import {
  ChangeRoleRequestSchema,
  CreateUserRequestSchema,
  DeleteUserRequestSchema,
  IssueLinkRequestSchema,
  MfaResetRequestSchema,
  SetPasswordRequestSchema,
  SuspendRequestSchema,
  UserListQuerySchema,
  UuidParamSchema,
  type AdminUser,
  type ChangeRoleRequest,
  type CreateUserRequest,
  type CreateUserResponse,
  type DeleteUserRequest,
  type DeleteUserResponse,
  type IssueLinkRequest,
  type IssuedLink,
  type SetPasswordRequest,
  type UserList,
} from '@tayyar/shared';
import type { z } from 'zod';
import { Client, type ClientContext } from '../../core/http/client-context.js';
import { CurrentSession, Roles } from '../auth/auth.decorators.js';
import type { ValidSession } from '../auth/session.service.js';
import { AdminUsersService } from './admin-users.service.js';

/** ADMIN only, session only (no PAT), ACTIVE session (MFA done). */
@Roles('ADMIN')
@Controller('v1/admin/users')
export class AdminUsersController {
  constructor(private readonly users: AdminUsersService) {}

  @Get()
  list(@Query({ schema: UserListQuerySchema }) query: z.infer<typeof UserListQuerySchema>): Promise<UserList> {
    return this.users.list(query.q, query.page, query.status);
  }

  @Post()
  @HttpCode(HttpStatus.CREATED)
  create(
    @CurrentSession() { user }: ValidSession,
    @Body({ schema: CreateUserRequestSchema }) body: CreateUserRequest,
    @Client() client: ClientContext,
  ): Promise<CreateUserResponse> {
    return this.users.create(user, body, client);
  }

  @Post(':id/suspend')
  @HttpCode(HttpStatus.OK)
  suspend(
    @CurrentSession() { user }: ValidSession,
    @Param('id', { schema: UuidParamSchema }) id: string,
    @Body({ schema: SuspendRequestSchema }) body: z.infer<typeof SuspendRequestSchema>,
    @Client() client: ClientContext,
  ): Promise<AdminUser> {
    return this.users.suspend(user, id, body.reason, client);
  }

  @Post(':id/reactivate')
  @HttpCode(HttpStatus.OK)
  reactivate(
    @CurrentSession() { user }: ValidSession,
    @Param('id', { schema: UuidParamSchema }) id: string,
    @Client() client: ClientContext,
  ): Promise<AdminUser> {
    return this.users.reactivate(user, id, client);
  }

  @Post(':id/role')
  @HttpCode(HttpStatus.OK)
  changeRole(
    @CurrentSession() { user }: ValidSession,
    @Param('id', { schema: UuidParamSchema }) id: string,
    @Body({ schema: ChangeRoleRequestSchema }) body: ChangeRoleRequest,
    @Client() client: ClientContext,
  ): Promise<AdminUser> {
    return this.users.changeRole(user, id, body.systemRole, client);
  }

  @Post(':id/password-reset')
  @HttpCode(HttpStatus.CREATED)
  passwordReset(
    @CurrentSession() { user }: ValidSession,
    @Param('id', { schema: UuidParamSchema }) id: string,
    @Body({ schema: IssueLinkRequestSchema }) body: IssueLinkRequest,
    @Client() client: ClientContext,
  ): Promise<IssuedLink> {
    return this.users.issuePasswordReset(user, id, body?.delivery, client);
  }

  @Post(':id/mfa-reset')
  @HttpCode(HttpStatus.OK)
  mfaReset(
    @CurrentSession() { user }: ValidSession,
    @Param('id', { schema: UuidParamSchema }) id: string,
    @Body({ schema: MfaResetRequestSchema }) body: z.infer<typeof MfaResetRequestSchema>,
    @Client() client: ClientContext,
  ): Promise<AdminUser> {
    return this.users.resetMfa(user, id, body.reason, client);
  }

  /** ADR-077: sets another user's password (policy applies, their sessions end). */
  @Post(':id/password')
  @HttpCode(HttpStatus.OK)
  setPassword(
    @CurrentSession() { user }: ValidSession,
    @Param('id', { schema: UuidParamSchema }) id: string,
    @Body({ schema: SetPasswordRequestSchema }) body: SetPasswordRequest,
    @Client() client: ClientContext,
  ): Promise<AdminUser> {
    return this.users.setPassword(user, id, body.password, client);
  }

  /** ADR-077: removes a user who left no trace, otherwise anonymises the account. */
  @Delete(':id')
  @HttpCode(HttpStatus.OK)
  remove(
    @CurrentSession() { user }: ValidSession,
    @Param('id', { schema: UuidParamSchema }) id: string,
    @Body({ schema: DeleteUserRequestSchema }) body: DeleteUserRequest,
    @Client() client: ClientContext,
  ): Promise<DeleteUserResponse> {
    return this.users.deleteUser(user, id, body, client);
  }
}
