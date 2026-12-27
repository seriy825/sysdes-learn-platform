import type { NestExpressApplication } from '@nestjs/platform-express';
import { Test } from '@nestjs/testing';
import { AppModule } from '../src/app.module.js';
import { setupApp } from '../src/app.setup.js';
import { Config, loadConfig } from '../src/config/config.js';

/** Every app in a test process needs its own metrics port, 0 takes a free one. */
export async function createApp(overrides: Partial<Config> = {}): Promise<NestExpressApplication> {
  const module = await Test.createTestingModule({ imports: [AppModule] })
    .overrideProvider(Config)
    .useValue({ ...loadConfig(), METRICS_PORT: 0, ...overrides })
    .compile();
  const app = module.createNestApplication<NestExpressApplication>();
  setupApp(app);
  return app.init();
}

/** Signs in and returns the Cookie header for the next requests. */
export function cookieOf(response: { headers: Record<string, unknown> }): string {
  const [cookie = ''] = response.headers['set-cookie'] as string[];
  return cookie.split(';')[0] ?? '';
}
