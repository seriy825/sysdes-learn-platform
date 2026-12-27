import { Module } from '@nestjs/common';
import { TypeOrmModule } from '@nestjs/typeorm';
import { AuthModule } from './auth/auth.module.js';
import { AvatarsModule } from './avatars/avatars.module.js';
import { Config } from './config/config.js';
import { ConfigModule } from './config/config.module.js';
import { dataSourceOptions } from './database/data-source-options.js';
import { HealthController } from './health/health.controller.js';
import { MetricsServer } from './observability/metrics-server.js';
import { OrdersModule } from './orders/orders.module.js';
import { ProductsModule } from './products/products.module.js';
import { UsersModule } from './users/users.module.js';

@Module({
  imports: [
    ConfigModule,
    TypeOrmModule.forRootAsync({ inject: [Config], useFactory: dataSourceOptions }),
    AuthModule,
    UsersModule,
    AvatarsModule,
    ProductsModule,
    OrdersModule,
  ],
  controllers: [HealthController],
  providers: [MetricsServer],
})
export class AppModule {}
