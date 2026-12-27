import { Global, Logger, Module, type OnApplicationShutdown } from '@nestjs/common';
import { Redis } from 'ioredis';
import { Config } from '../config/config.js';

/** Provides a connected `Redis` client. When Redis is down or slow, commands reject quickly. */
@Global()
@Module({
  providers: [{ provide: Redis, inject: [Config], useFactory: createClient }],
  exports: [Redis],
})
export class RedisModule implements OnApplicationShutdown {
  constructor(private readonly redis: Redis) {}

  async onApplicationShutdown(): Promise<void> {
    // QUIT lets commands in flight finish. Without a connection it rejects, and there is nothing to wait for.
    await this.redis.quit().catch(() => this.redis.disconnect());
  }
}

function createClient({ CACHE_HOST, CACHE_PORT }: Config): Redis {
  const logger = new Logger('Redis');
  const redis = new Redis({
    host: CACHE_HOST,
    port: CACHE_PORT,
    connectTimeout: 1000,
    commandTimeout: 500,
    enableOfflineQueue: false,
    maxRetriesPerRequest: 0,
  });
  // Without a listener ioredis prints every error to stderr itself.
  redis.on('error', (error: Error) => logger.warn(`Connection: ${error.message}`));
  redis.on('ready', () => logger.log('Connected'));
  return redis;
}
