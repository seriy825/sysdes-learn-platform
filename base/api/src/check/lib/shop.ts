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
  if (count === 0) throw new Error('В базе нет данных. Сначала выполните make seed.');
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
    detail: `p95 = ${p95.toFixed(1)} мс при пороге ${thresholdMs} мс, запросов: ${requests}, ошибок: ${failures}.`,
    hint:
      failures > 0
        ? 'API отвечает ошибками. Посмотрите docker compose logs api.'
        : 'Найдите самый дорогой запрос через make top-queries и посмотрите его план.',
  };
}

/** Buys one product, looks at the result through the API and removes the order again. */
export async function checkOrderCreation(context: CheckContext): Promise<CheckResult> {
  const { dataSource, apiUrl } = context;
  const { manager } = dataSource;
  const headers = { 'X-User-Id': String(EMPTY_USER), 'Content-Type': 'application/json' };
  const result = {
    title: 'Создание заказа работает',
    hint: 'Запись сломана или данные не совпадают. Посмотрите docker compose logs api и свои миграции.',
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
    return { ...result, passed: false, detail: `POST /api/orders вернул ${created.status}.` };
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
        ? `Заказ создан за ${elapsed.toFixed(0)} мс, виден первым в списке, остаток уменьшился. Тестовый заказ удалён.`
        : 'Заказ создан, но список заказов, сумма или остаток неверны. Тестовый заказ удалён.',
    };
  } finally {
    await dataSource.transaction(async (transaction) => {
      await transaction.delete(OrderItem, { orderId: order.id });
      await transaction.delete(Order, { id: order.id });
      await transaction.increment(Product, { id: product.id }, 'stock', 1);
    });
  }
}
