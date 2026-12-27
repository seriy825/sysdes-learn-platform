import { Module } from '@nestjs/common';
import { TypeOrmModule } from '@nestjs/typeorm';
import { User } from '../users/user.entity.js';
import { AuthController } from './auth.controller.js';
import { SessionsService } from './sessions.service.js';

/** Exports what CurrentUserGuard needs. */
@Module({
  imports: [TypeOrmModule.forFeature([User])],
  controllers: [AuthController],
  providers: [SessionsService],
  exports: [TypeOrmModule, SessionsService],
})
export class AuthModule {}
