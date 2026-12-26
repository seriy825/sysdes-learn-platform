import { type INestApplication, ValidationPipe } from '@nestjs/common';
import { Config } from './config/config.js';
import { createLogger, NestLogger } from './observability/logger.js';
import { requestObserver } from './observability/request-observer.js';

export function setupApp(app: INestApplication): void {
  const logger = createLogger(app.get(Config).LOG_LEVEL);
  app.useLogger(new NestLogger(logger));
  app.use(requestObserver(logger));
  app.setGlobalPrefix('api');
  app.useGlobalPipes(
    new ValidationPipe({ transform: true, whitelist: true, forbidNonWhitelisted: true }),
  );
  app.enableShutdownHooks();
}
