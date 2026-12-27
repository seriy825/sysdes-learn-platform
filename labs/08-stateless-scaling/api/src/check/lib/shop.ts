import { type DataSource, type EntityManager, In, MoreThan } from 'typeorm';
import { OrderItem } from '../../orders/order-item.entity.js';
import { Order } from '../../orders/order.entity.js';
import type { OrderView } from '../../orders/orders.service.js';
import { Product } from '../../products/product.entity.js';
import type { CheckResult } from './report.js';

export interface CheckContext {
  dataSource: DataSource;
  apiUrl: string;
}

/** A signed-in user at one address: a replica or the load balancer. */
export interface Session {
  origin: string;
  userId: number;
  /** Every cookie of the sign-in response, also those a load balancer added. */
  cookie: string;
  /** What the sign-in answered. */
  user: unknown;
}

/** A hanging replica must fail a check, not stop it. */
const TIMEOUT_MS = 10_000;

export async function signIn(origin: string, userId: number): Promise<Session> {
  const response = await fetch(`${origin}/api/auth/login`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ userId }),
    signal: AbortSignal.timeout(TIMEOUT_MS),
  });
  const user = (await response.json().catch(() => null)) as unknown;
  const cookie = response.headers
    .getSetCookie()
    .map((line) => line.split(';')[0])
    .join('; ');
  if (!response.ok || !cookie) {
    throw new Error(`POST /api/auth/login returned ${response.status}, cookies: ${cookie || '-'}.`);
  }
  return { origin, userId, cookie, user };
}

/** Sends a request with the session, to its own address or to another one. */
export function send(
  { origin, cookie }: Session,
  path: string,
  init: RequestInit = {},
  to = origin,
): Promise<Response> {
  const headers = { ...(init.headers as Record<string, string>), Cookie: cookie };
  return fetch(`${to}/api${path}`, { signal: AbortSignal.timeout(TIMEOUT_MS), ...init, headers });
}

/** The orders as the API must return them, read directly from the database. */
export async function expectedOrders(
  dataSource: DataSource,
  userId: number,
  limit: number,
): Promise<OrderView[]> {
  const rows = await dataSource.query<object[]>(
    `
    SELECT o.id, o.status, o.total_cents AS "totalCents", o.created_at AS "createdAt",
           ARRAY(
             SELECT json_build_object(
                      'productId', i.product_id, 'productName', p.name,
                      'quantity', i.quantity, 'unitPriceCents', i.unit_price_cents)
             FROM order_items AS i
             JOIN products AS p ON p.id = i.product_id
             WHERE i.order_id = o.id
             ORDER BY i.id
           ) AS items
    FROM orders AS o
    WHERE o.user_id = $1
    ORDER BY o.created_at DESC, o.id DESC
    LIMIT $2
  `,
    [userId, limit],
  );
  return asJson(rows) as OrderView[];
}

/** The same conversion that an API response goes through, for example of dates. */
export function asJson(value: unknown): unknown {
  return JSON.parse(JSON.stringify(value)) as unknown;
}

/** The first expected value that `actual` lacks, or null. Additional fields are fine. */
export function findDifference(actual: unknown, expected: unknown, path: string): string | null {
  if (typeof expected !== 'object' || expected === null) {
    return actual === expected
      ? null
      : `${path} is ${JSON.stringify(actual) ?? 'missing'}, expected ${JSON.stringify(expected)}`;
  }
  if (Array.isArray(expected)) {
    if (!Array.isArray(actual)) return `${path} is not a list`;
    if (actual.length !== expected.length) {
      return `${path}.length is ${actual.length}, expected ${expected.length}`;
    }
  }
  for (const [key, value] of Object.entries(expected)) {
    const difference = findDifference(
      (actual as Record<string, unknown> | null | undefined)?.[key],
      value,
      Array.isArray(expected) ? `${path}[${key}]` : `${path}.${key}`,
    );
    if (difference) return difference;
  }
  return null;
}

/**
 * Units of a product in the stock and in all orders together. A correct purchase only moves units,
 * so this number stays the same even while other customers buy.
 */
async function countUnits(manager: EntityManager, productId: number): Promise<number> {
  const [row] = await manager.query<{ units: number }[]>(
    `SELECT (stock + (SELECT coalesce(sum(quantity), 0)
                      FROM order_items WHERE product_id = $1))::integer AS units
     FROM products WHERE id = $1`,
    [productId],
  );
  return row?.units ?? 0;
}

/** Buys one product, looks at the result through the API and removes the order again. */
export async function checkOrderCreation(
  { dataSource }: CheckContext,
  session: Session,
): Promise<CheckResult> {
  const { manager } = dataSource;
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

  const { userId } = session;
  const unitsBefore = await countUnits(manager, product.id);
  const lastId = (await manager.maximum(Order, 'id', { userId })) ?? 0;

  try {
    const startedAt = performance.now();
    const created = await send(session, '/orders', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ items: [{ productId: product.id, quantity: 1 }] }),
    });
    const elapsed = performance.now() - startedAt;
    if (created.status !== 201) {
      return { ...result, passed: false, detail: `POST /api/orders returned ${created.status}.` };
    }
    const answer = (await created.json()) as unknown;
    const [order] = await expectedOrders(dataSource, userId, 1);
    if (!order || order.id <= lastId) {
      const detail =
        'POST /api/orders returned 201, but the database has no new order of the user.';
      return { ...result, passed: false, detail };
    }

    const bought = {
      totalCents: product.priceCents,
      items: [
        {
          productId: product.id,
          productName: product.name,
          quantity: 1,
          unitPriceCents: product.priceCents,
        },
      ],
    };
    const listed = (await (await send(session, '/users/orders?limit=1')).json()) as unknown;
    const units = await countUnits(manager, product.id);
    const problem =
      findDifference(order, bought, 'Database: order') ??
      findDifference(answer, order, 'POST /api/orders: answer') ??
      findDifference(listed, { items: [order] }, 'GET /api/users/orders: answer') ??
      (units === unitsBefore
        ? null
        : `The stock did not go down by exactly the ordered quantity: stock and orders together have ${units} units of the product, before the order ${unitsBefore}`);
    return {
      ...result,
      passed: !problem,
      detail: problem
        ? `${problem}. The test order was deleted.`
        : `The order was created in ${elapsed.toFixed(0)} ms, it is first in the list, the stock went down by one. The test order was deleted.`,
    };
  } finally {
    await dataSource.transaction(async (transaction) => {
      // Nobody else can buy the product until the end of the transaction.
      await transaction.findOneOrFail(Product, {
        where: { id: product.id },
        lock: { mode: 'pessimistic_write' },
      });
      const orders = await transaction.findBy(Order, { userId, id: MoreThan(lastId) });
      const ids = orders.map((order) => order.id);
      await transaction.delete(OrderItem, { orderId: In(ids) });
      await transaction.delete(Order, { id: In(ids) });
      const missing = unitsBefore - (await countUnits(transaction, product.id));
      await transaction.increment(Product, { id: product.id }, 'stock', missing);
    });
  }
}
