import { Controller, Get, Param } from '@nestjs/common';
import { UsernameSchema, type UserProfile } from '@tayyar/shared';
import { AllowPat, CurrentAuth, type AuthContext } from '../auth/auth.decorators.js';
import { ProfileService } from './profile.service.js';

/** Profile page data (ADR-047): public fields and activity the caller may see. */
@Controller('v1/users')
export class ProfileController {
  constructor(private readonly profiles: ProfileService) {}

  @Get(':username/profile')
  @AllowPat('api:read')
  profile(@CurrentAuth() auth: AuthContext, @Param('username', { schema: UsernameSchema }) username: string): Promise<UserProfile> {
    return this.profiles.profile(auth, username);
  }
}
