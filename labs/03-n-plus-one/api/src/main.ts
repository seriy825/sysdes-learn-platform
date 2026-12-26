import 'reflect-metadata';
import { NestFactory } from '@nestjs/core';
import type { NestExpressApplication } from '@nestjs/platform-express';
import { AppModule } from './app.module.js';
import { setupApp } from './app.setup.js';
import { Config } from './config/config.js';

const app = await NestFactory.create<NestExpressApplication>(AppModule, { bufferLogs: true });
setupApp(app);
app.disable('x-powered-by');
await app.listen(app.get(Config).PORT);
