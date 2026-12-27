import { ValidationPipe } from '@nestjs/common';
import type { NestExpressApplication } from '@nestjs/platform-express';
import { Config } from './config/config.js';
import { createLogger, NestLogger } from './observability/logger.js';
import { requestObserver } from './observability/request-observer.js';

const MAX_AVATAR_BYTES = 100 * 1024;

export function setupApp(app: NestExpressApplication): void {
  const logger = createLogger(app.get(Config).LOG_LEVEL);
  app.useLogger(new NestLogger(logger));
  app.use(requestObserver(logger));
  app.useBodyParser('raw', { type: 'image/jpeg', limit: MAX_AVATAR_BYTES });
  app.setGlobalPrefix('api');
  app.useGlobalPipes(
    new ValidationPipe({ transform: true, whitelist: true, forbidNonWhitelisted: true }),
  );
  app.enableShutdownHooks();
}
