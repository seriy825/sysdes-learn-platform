import {
  type CanActivate,
  createParamDecorator,
  type ExecutionContext,
  Injectable,
  UnauthorizedException,
} from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import type { Request } from 'express';
import { Repository } from 'typeorm';
import { User } from '../users/user.entity.js';
import { readSessionToken } from './session-cookie.js';
import { SessionsService } from './sessions.service.js';

type RequestWithUser = Request & { user: User };

@Injectable()
export class CurrentUserGuard implements CanActivate {
  constructor(
    private readonly sessions: SessionsService,
    @InjectRepository(User) private readonly users: Repository<User>,
  ) {}

  async canActivate(context: ExecutionContext): Promise<boolean> {
    const request = context.switchToHttp().getRequest<RequestWithUser>();
    const token = readSessionToken(request);
    const id = token && this.sessions.findUserId(token);
    const user = id ? await this.users.findOneBy({ id }) : null;
    if (!user) throw new UnauthorizedException('Sign in first');
    request.user = user;
    return true;
  }
}

export const CurrentUser = createParamDecorator(
  (_data: unknown, context: ExecutionContext) =>
    context.switchToHttp().getRequest<RequestWithUser>().user,
);
