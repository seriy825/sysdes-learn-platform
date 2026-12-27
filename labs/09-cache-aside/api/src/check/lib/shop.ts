import type { DataSource } from 'typeorm';
import { OrderItem } from '../../orders/order-item.entity.js';
import { Order } from '../../orders/order.entity.js';
import type { OrderView } from '../../orders/orders.service.js';
import { Product } from '../../products/product.entity.js';
import { User } from '../../users/user.entity.js';
import type { LoadResult } from './load-test.js';
import type { CheckResult } from './report.js';

/** Reserved by the seed: many orders, a dozen orders, no orders. */
export const HEAVY_USER = 1;
export const ORDINARY_USER = 2;
export const EMPTY_USER = 3;

export interface CheckContext {
  dataSource: DataSource;
  apiUrl: string;
}

export async function countUsers({ dataSource }: CheckContext): Promise<number> {
  const count = await dataSource.manager.count(User);
  if (count === 0) throw new Error('The database is empty. Run make seed.');
  return count;
}

/** The multiplier spreads consecutive requests over the whole range of users. */
export function randomUser(index: number, userCount: number): number {
  return 1 + ((index * 7919 + 101) % userCount);
}

export function getOrders(apiUrl: string, userId: number, query: string): Promise<Response> {
  return fetch(`${apiUrl}/api/users/orders?${query}`, {
    headers: { 'X-User-Id': String(userId) },
  });
}

export function latencyResult(
  title: string,
  { requests, failures, p95 }: LoadResult,
  thresholdMs: number,
): CheckResult {
  return {
    title,
    passed: failures === 0 && p95 <= thresholdMs,
    detail: `p95 = ${p95.toFixed(1)} ms, threshold ${thresholdMs} ms, requests: ${requests}, errors: ${failures}.`,
    hint:
      failures > 0
        ? 'The API answers with errors. Look at docker compose logs api.'
        : 'Find the most expensive query with make top-queries and look at its plan.',
  };
}

/** Buys one product, looks at the result through the API and removes the order again. */
export async function checkOrderCreation(context: CheckContext): Promise<CheckResult> {
  const { dataSource, apiUrl } = context;
  const { manager } = dataSource;
  const headers = { 'X-User-Id': String(EMPTY_USER), 'Content-Type': 'application/json' };
  const result = {
    title: 'Creating an order works',
    hint: 'Writing is broken or the data does not match. Look at docker compose logs api and at your migrations.',
  };
  const product = await manager
    .createQueryBuilder(Product, 'p')
    .where('p.stock > 0')
    .orderBy('p.id')
    .limit(1)
    .getOneOrFail();

  const startedAt = performance.now();
  const created = await fetch(`${apiUrl}/api/orders`, {
    method: 'POST',
    headers,
    body: JSON.stringify({ items: [{ productId: product.id, quantity: 1 }] }),
  });
  const elapsed = performance.now() - startedAt;
  if (created.status !== 201) {
    return { ...result, passed: false, detail: `POST /api/orders returned ${created.status}.` };
  }
  const order = (await created.json()) as OrderView;

  try {
    const listed = await getOrders(apiUrl, EMPTY_USER, 'limit=1');
    const { items } = (await listed.json()) as { items: OrderView[] };
    const after = await manager.findOneByOrFail(Product, { id: product.id });
    const passed =
      items[0]?.id === order.id &&
      items[0].items.length === 1 &&
      order.totalCents === product.priceCents &&
      after.stock < product.stock;
    return {
      ...result,
      passed,
      detail: passed
        ? `The order was created in ${elapsed.toFixed(0)} ms, it is first in the list, the stock went down. The test order was deleted.`
        : 'The order was created, but the order list, the total or the stock is wrong. The test order was deleted.',
    };
  } finally {
    await dataSource.transaction(async (transaction) => {
      await transaction.delete(OrderItem, { orderId: order.id });
      await transaction.delete(Order, { id: order.id });
      await transaction.increment(Product, { id: product.id }, 'stock', 1);
    });
  }
}
