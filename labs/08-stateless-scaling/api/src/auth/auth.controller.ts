import { Body, Controller, HttpCode, NotFoundException, Post, Req, Res } from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import type { Request, Response } from 'express';
import { Repository } from 'typeorm';
import { Config } from '../config/config.js';
import { User } from '../users/user.entity.js';
import { LoginDto } from './login.dto.js';
import { readSessionToken, SESSION_COOKIE, sessionCookieOptions } from './session-cookie.js';
import { SessionsService } from './sessions.service.js';

/**
 * Demo sign-in, NOT authentication: there is no password, anyone can sign in as any user.
 * A public deployment must therefore hold demo data only.
 */
@Controller('auth')
export class AuthController {
  constructor(
    private readonly config: Config,
    private readonly sessions: SessionsService,
    @InjectRepository(User) private readonly users: Repository<User>,
  ) {}

  @Post('login')
  @HttpCode(200)
  async login(
    @Body() { userId }: LoginDto,
    @Req() request: Request,
    @Res({ passthrough: true }) response: Response,
  ): Promise<User> {
    const user = await this.users.findOneBy({ id: userId });
    if (!user) throw new NotFoundException(`User ${userId} not found`);

    const previous = readSessionToken(request);
    if (previous) this.sessions.delete(previous);
    response.cookie(SESSION_COOKIE, this.sessions.create(user.id), {
      ...sessionCookieOptions,
      maxAge: this.config.SESSION_TTL_SECONDS * 1000,
    });
    return user;
  }

  @Post('logout')
  @HttpCode(204)
  logout(@Req() request: Request, @Res({ passthrough: true }) response: Response): void {
    const token = readSessionToken(request);
    if (token) this.sessions.delete(token);
    response.clearCookie(SESSION_COOKIE, sessionCookieOptions);
  }
}
