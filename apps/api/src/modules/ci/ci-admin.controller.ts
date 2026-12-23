import { Body, Controller, Delete, Get, HttpCode, HttpStatus, Param, ParseUUIDPipe, Post } from '@nestjs/common';
import { CreateCiImageRequestSchema, type CiAdminStatus, type CiAllowedImage, type CreateCiImageRequest } from '@tayyar/shared';
import { Client, type ClientContext } from '../../core/http/client-context.js';
import { CurrentAuth, Roles, type AuthContext } from '../auth/auth.decorators.js';
import { CiAdminService } from './ci-admin.service.js';

/** CI settings (ADR-060 §7, §14): the image allow-list (ADMIN) and the runner status (ADMIN, AUDITOR). */
@Roles('ADMIN', 'AUDITOR')
@Controller('v1/admin/ci')
export class CiAdminController {
  constructor(private readonly admin: CiAdminService) {}

  @Get()
  status(): Promise<CiAdminStatus> {
    return this.admin.status();
  }

  @Roles('ADMIN')
  @Post('images')
  addImage(@CurrentAuth() auth: AuthContext, @Body({ schema: CreateCiImageRequestSchema }) body: CreateCiImageRequest, @Client() client: ClientContext): Promise<CiAllowedImage> {
    return this.admin.addImage(auth, body, client);
  }

  @Roles('ADMIN')
  @Delete('images/:id')
  @HttpCode(HttpStatus.NO_CONTENT)
  async removeImage(@CurrentAuth() auth: AuthContext, @Param('id', ParseUUIDPipe) id: string, @Client() client: ClientContext): Promise<void> {
    await this.admin.removeImage(auth, id, client);
  }
}
