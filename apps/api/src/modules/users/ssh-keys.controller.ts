import { Body, Controller, Delete, Get, HttpCode, HttpStatus, NotFoundException, Param, Post } from '@nestjs/common';
import { AddSshKeyRequestSchema, UuidParamSchema, type AddSshKeyRequest, type SshKey } from '@tayyar/shared';
import { Client, type ClientContext } from '../../core/http/client-context.js';
import { CurrentSession } from '../auth/auth.decorators.js';
import type { ValidSession } from '../auth/session.service.js';
import { SshKeysService } from './ssh-keys.service.js';

/** The caller's SSH keys (ADR-040); session only, like PATs: a token cannot add keys. */
@Controller('v1/user/ssh-keys')
export class SshKeysController {
  constructor(private readonly keys: SshKeysService) {}

  @Get()
  list(@CurrentSession() current: ValidSession): Promise<SshKey[]> {
    return this.keys.list(current.user.id);
  }

  @Post()
  @HttpCode(HttpStatus.CREATED)
  add(
    @CurrentSession() current: ValidSession,
    @Body({ schema: AddSshKeyRequestSchema }) body: AddSshKeyRequest,
    @Client() client: ClientContext,
  ): Promise<SshKey> {
    return this.keys.add(current, body, client);
  }

  @Delete(':id')
  @HttpCode(HttpStatus.NO_CONTENT)
  async remove(
    @CurrentSession() current: ValidSession,
    @Param('id', { schema: UuidParamSchema }) id: string,
    @Client() client: ClientContext,
  ): Promise<void> {
    if (!(await this.keys.remove(current, id, client))) throw new NotFoundException();
  }
}
