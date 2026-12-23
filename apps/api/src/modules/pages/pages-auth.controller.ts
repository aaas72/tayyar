import { Body, Controller, HttpCode, HttpStatus, Post } from '@nestjs/common';
import { PagesAuthQuerySchema, type PagesAuthQuery, type PagesAuthResponse } from '@tayyar/shared';
import { CurrentAuth, type AuthContext } from '../auth/auth.decorators.js';
import { NoResourcePermission } from '../rbac/permission.guard.js';
import { PagesAccessService } from './pages-access.service.js';

/**
 * ADR-066 §4 step 2: the app's /pages-auth page asks for a one-time code
 * for the site the user wants to open (session only, no PAT; CSRF as for
 * every write).
 */
@Controller('v1/pages-auth')
export class PagesAuthController {
  constructor(private readonly access: PagesAccessService) {}

  @Post()
  @HttpCode(HttpStatus.OK)
  @NoResourcePermission('the site is found by its label; PagesAccessService checks AccessPolicy (repository.read through membership) or the company-wide setting')
  code(@CurrentAuth() auth: AuthContext, @Body({ schema: PagesAuthQuerySchema }) body: PagesAuthQuery): Promise<PagesAuthResponse> {
    return this.access.issueCode(auth, body);
  }
}
