import type { Server } from 'node:http';
import type { INestApplication } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import { AppModule } from '../src/app.module.js';
import { setupApp } from '../src/app.setup.js';
import { Config, loadConfig } from '../src/config/config.js';

/** Starts the whole app. Port 0 for metrics lets several apps run in one test. */
export async function startApp(overrides: Partial<Config> = {}): Promise<INestApplication<Server>> {
  const module = await Test.createTestingModule({ imports: [AppModule] })
    .overrideProvider(Config)
    .useValue({ ...loadConfig(), METRICS_PORT: 0, ...overrides })
    .compile();
  const app = module.createNestApplication<INestApplication<Server>>();
  setupApp(app);
  await app.init();
  return app;
}
