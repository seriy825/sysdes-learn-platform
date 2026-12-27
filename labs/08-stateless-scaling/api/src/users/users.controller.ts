import { Controller, Get, UseGuards } from '@nestjs/common';
import { CurrentUser, CurrentUserGuard } from '../auth/current-user.js';
import { User } from './user.entity.js';

@Controller('users')
@UseGuards(CurrentUserGuard)
export class UsersController {
  @Get('me')
  me(@CurrentUser() user: User): User {
    return user;
  }
}
