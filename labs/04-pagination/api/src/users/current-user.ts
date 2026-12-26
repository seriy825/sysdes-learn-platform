import {
  BadRequestException,
  type CanActivate,
  createParamDecorator,
  type ExecutionContext,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import type { Request } from 'express';
import { Repository } from 'typeorm';
import { parseId } from '../common/parse-id.js';
import { User } from './user.entity.js';

type RequestWithUser = Request & { user: User };

/**
 * Demo identity, NOT authentication: whoever sends the header becomes that user.
 * A public deployment must therefore hold demo data only.
 */
@Injectable()
export class CurrentUserGuard implements CanActivate {
  constructor(@InjectRepository(User) private readonly users: Repository<User>) {}

  async canActivate(context: ExecutionContext): Promise<boolean> {
    const request = context.switchToHttp().getRequest<RequestWithUser>();
    const id = parseId(request.get('x-user-id'));
    if (id === null) {
      throw new BadRequestException('X-User-Id header must be a positive integer');
    }
    const user = await this.users.findOneBy({ id });
    if (!user) throw new NotFoundException(`User ${id} not found`);
    request.user = user;
    return true;
  }
}

export const CurrentUser = createParamDecorator(
  (_data: unknown, context: ExecutionContext) =>
    context.switchToHttp().getRequest<RequestWithUser>().user,
);
