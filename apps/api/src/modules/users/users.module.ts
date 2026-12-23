import { Module } from '@nestjs/common';
import { AuthModule } from '../auth/auth.module.js';
import { AdminUsersController } from './admin-users.controller.js';
import { AdminUsersService } from './admin-users.service.js';
import { ProfileController } from './profile.controller.js';
import { ProfileService } from './profile.service.js';
import { SshKeysController } from './ssh-keys.controller.js';
import { SshKeysService } from './ssh-keys.service.js';
import { UserController } from './user.controller.js';
import { UserDirectoryController } from './user-directory.controller.js';

@Module({
  imports: [AuthModule],
  controllers: [AdminUsersController, UserController, UserDirectoryController, ProfileController, SshKeysController],
  providers: [AdminUsersService, SshKeysService, ProfileService],
  exports: [SshKeysService],
})
export class UsersModule {}
