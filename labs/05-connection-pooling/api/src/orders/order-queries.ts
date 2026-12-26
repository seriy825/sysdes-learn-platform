import type { EntityManager, SelectQueryBuilder } from 'typeorm';
import { Product } from '../products/product.entity.js';
import { OrderItem } from './order-item.entity.js';
import { Order, type OrderStatus } from './order.entity.js';

export interface OrderItemRow {
  orderId: number;
  productId: number;
  productName: string;
  quantity: number;
  unitPriceCents: number;
}

export interface LatestOrdersFilter {
  userId: number;
  limit: number;
  status?: OrderStatus;
}

export function latestOrdersQuery(
  manager: EntityManager,
  { userId, limit, status }: LatestOrdersFilter,
): SelectQueryBuilder<Order> {
  const query = manager
    .createQueryBuilder(Order, 'o')
    .where('o.userId = :userId', { userId })
    .orderBy('o.createdAt', 'DESC')
    .addOrderBy('o.id', 'DESC')
    .limit(limit);
  return status ? query.andWhere('o.status = :status', { status }) : query;
}

export function orderItemsQuery(
  manager: EntityManager,
  orderIds: number[],
): SelectQueryBuilder<OrderItem> {
  return manager
    .createQueryBuilder(OrderItem, 'i')
    .innerJoin(Product, 'p', 'p.id = i.productId')
    .select('i.orderId', 'orderId')
    .addSelect('i.productId', 'productId')
    .addSelect('p.name', 'productName')
    .addSelect('i.quantity', 'quantity')
    .addSelect('i.unitPriceCents', 'unitPriceCents')
    .where('i.orderId = ANY(:orderIds)', { orderIds })
    .orderBy('i.orderId')
    .addOrderBy('i.id');
}
