import type { EntityManager, SelectQueryBuilder } from 'typeorm';
import { Order, type OrderStatus } from './order.entity.js';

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
