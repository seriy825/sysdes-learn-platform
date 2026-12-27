import { Module } from '@nestjs/common';
import { TypeOrmModule } from '@nestjs/typeorm';
import { Config } from './config/config.js';
import { ConfigModule } from './config/config.module.js';
import { dataSourceOptions } from './database/data-source-options.js';
import { HealthController } from './health/health.controller.js';
import { MetricsServer } from './observability/metrics-server.js';
import { OrdersModule } from './orders/orders.module.js';
import { ProductsModule } from './products/products.module.js';
import { RedisModule } from './redis/redis.module.js';
import { UsersModule } from './users/users.module.js';

@Module({
  imports: [
    ConfigModule,
    TypeOrmModule.forRootAsync({ inject: [Config], useFactory: dataSourceOptions }),
    RedisModule,
    UsersModule,
    ProductsModule,
    OrdersModule,
  ],
  controllers: [HealthController],
  providers: [MetricsServer],
})
export class AppModule {}
