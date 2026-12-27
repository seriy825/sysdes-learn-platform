import {
  BadRequestException,
  Controller,
  Delete,
  Get,
  Header,
  HttpCode,
  NotFoundException,
  Put,
  Req,
  StreamableFile,
  UnsupportedMediaTypeException,
  UseGuards,
} from '@nestjs/common';
import type { Request } from 'express';
import { CurrentUser, CurrentUserGuard } from '../auth/current-user.js';
import { User } from '../users/user.entity.js';
import { AvatarsService } from './avatars.service.js';

const JPEG_SIGNATURE = Buffer.from([0xff, 0xd8, 0xff]);

@Controller('users/me/avatar')
@UseGuards(CurrentUserGuard)
export class AvatarsController {
  constructor(private readonly avatars: AvatarsService) {}

  @Get()
  @Header('Cache-Control', 'no-store')
  @Header('X-Content-Type-Options', 'nosniff')
  async get(@CurrentUser() user: User): Promise<StreamableFile> {
    const image = await this.avatars.find(user.id);
    if (!image) throw new NotFoundException('No photo');
    return new StreamableFile(image, { type: 'image/jpeg', length: image.length });
  }

  /** The body parser for image/jpeg and its size limit are set in app.setup.ts. */
  @Put()
  @HttpCode(204)
  async put(@CurrentUser() user: User, @Req() request: Request): Promise<void> {
    if (!request.is('image/jpeg')) {
      throw new UnsupportedMediaTypeException('Send the photo as image/jpeg');
    }
    const image = request.body as unknown;
    if (!Buffer.isBuffer(image) || !image.subarray(0, 3).equals(JPEG_SIGNATURE)) {
      throw new BadRequestException('The file is not a JPEG');
    }
    await this.avatars.save(user.id, image);
  }

  @Delete()
  @HttpCode(204)
  async delete(@CurrentUser() user: User): Promise<void> {
    if (!(await this.avatars.delete(user.id))) throw new NotFoundException('No photo');
  }
}
