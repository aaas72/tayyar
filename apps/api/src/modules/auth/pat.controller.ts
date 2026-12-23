import { Body, Controller, Delete, Get, HttpCode, HttpStatus, NotFoundException, Param, Post, Res } from '@nestjs/common';
import {
  CreatePatRequestSchema,
  UuidParamSchema,
  type CreatePatRequest,
  type CreatePatResponse,
  type Pat,
} from '@tayyar/shared';
import type { Response } from 'express';
import { Client, type ClientContext } from '../../core/http/client-context.js';
import { CurrentSession } from './auth.decorators.js';
import { PatService } from './pat.service.js';
import type { ValidSession } from './session.service.js';

/**
 * Token management: ACTIVE session only. No @AllowPat, so a PAT can never
 * list, create or revoke tokens (SECURITY §5.4).
 */
@Controller('v1/auth/tokens')
export class PatController {
  constructor(private readonly pats: PatService) {}

  @Get()
  list(@CurrentSession() current: ValidSession): Promise<Pat[]> {
    return this.pats.list(current.user.id);
  }

  @Post()
  @HttpCode(HttpStatus.CREATED)
  create(
    @CurrentSession() current: ValidSession,
    @Body({ schema: CreatePatRequestSchema }) body: CreatePatRequest,
    @Res({ passthrough: true }) res: Response,
    @Client() client: ClientContext,
  ): Promise<CreatePatResponse> {
    res.setHeader('Cache-Control', 'no-store');
    return this.pats.create(current, body, client);
  }

  @Delete(':id')
  @HttpCode(HttpStatus.NO_CONTENT)
  async revoke(
    @CurrentSession() current: ValidSession,
    @Param('id', { schema: UuidParamSchema }) id: string,
    @Client() client: ClientContext,
  ): Promise<void> {
    if (!(await this.pats.revoke(current, id, client))) throw new NotFoundException();
  }
}
