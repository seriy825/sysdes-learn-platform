import type { DataSourceOptions } from 'typeorm';
import type { Config } from '../config/config.js';
import { OrderItem } from '../orders/order-item.entity.js';
import { Order } from '../orders/order.entity.js';
import { Product } from '../products/product.entity.js';
import { User } from '../users/user.entity.js';

export function dataSourceOptions(config: Config): DataSourceOptions {
  return {
    type: 'postgres',
    host: config.DB_HOST,
    port: config.DB_PORT,
    database: config.DB_NAME,
    username: config.DB_USER,
    password: config.DB_PASSWORD,
    poolSize: config.DB_POOL_SIZE,
    entities: [User, Product, Order, OrderItem],
    synchronize: false,
    // Identifiers stay far below 2^53, so plain numbers are safe.
    parseInt8: true,
  };
}
