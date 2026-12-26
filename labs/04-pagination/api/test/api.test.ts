import 'reflect-metadata';
import type { Server } from 'node:http';
import type { INestApplication } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import request from 'supertest';
import { DataSource } from 'typeorm';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { AppModule } from '../src/app.module.js';
import { setupApp } from '../src/app.setup.js';
import { registry } from '../src/observability/request-observer.js';
import type { OrderView } from '../src/orders/orders.service.js';

const ALICE = 1;
const BOB = 2;
const NEWCOMER = 3;

let app: INestApplication<Server>;
let dataSource: DataSource;

beforeAll(async () => {
  const module = await Test.createTestingModule({ imports: [AppModule] }).compile();
  app = module.createNestApplication();
  setupApp(app);
  await app.init();
  dataSource = app.get(DataSource);
});

afterAll(() => app.close());

beforeEach(async () => {
  await dataSource.query('TRUNCATE order_items, orders, products, users RESTART IDENTITY CASCADE');
  await dataSource.query(`
    INSERT INTO users (email, name)
    VALUES ('alice@example.com', 'Alice'), ('bob@example.com', 'Bob'), ('new@example.com', 'New')
  `);
  await dataSource.query(`
    INSERT INTO products (name, description, price_cents, stock)
    VALUES ('Cup', 'A cup', 1000, 10), ('Lamp', 'A lamp', 2500, 5), ('Bag', 'A bag', 4000, 0)
  `);
  // Forty orders, alternating between Alice and Bob. Pairs share a timestamp to test tie-breaking.
  await dataSource.query(`
    INSERT INTO orders (user_id, status, total_cents, created_at)
    SELECT 1 + n % 2,
           CASE WHEN n % 4 = 0 THEN 'cancelled' ELSE 'delivered' END,
           3500,
           timestamptz '2026-01-01' + ((n * 7) % 40) / 4 * interval '1 day'
    FROM generate_series(1, 40) AS n
  `);
  await dataSource.query(`
    INSERT INTO order_items (order_id, product_id, quantity, unit_price_cents)
    SELECT o.id, p.id, 1, p.price_cents FROM orders AS o CROSS JOIN products AS p WHERE p.id <= 2
  `);
});

const http = () => request(app.getHttpServer());

async function listOrders(userId: number, query = ''): Promise<OrderView[]> {
  const response = await http()
    .get(`/api/users/orders${query}`)
    .set('X-User-Id', String(userId))
    .expect(200);
  return (response.body as { items: OrderView[] }).items;
}

const createOrder = (userId: number, items: object[]) =>
  http().post('/api/orders').set('X-User-Id', String(userId)).send({ items });

async function stockOf(productId: number): Promise<number> {
  const rows = await dataSource.query<{ stock: number }[]>(
    'SELECT stock FROM products WHERE id = $1',
    [productId],
  );
  return rows[0]?.stock ?? Number.NaN;
}

async function countOrders(): Promise<number> {
  const rows = await dataSource.query<{ count: number }[]>('SELECT count(*) FROM orders');
  return rows[0]?.count ?? Number.NaN;
}

describe('GET /api/users/orders', () => {
  it('returns only the orders of the current user', async () => {
    const owners = await dataSource.query<{ id: number; user_id: number }[]>(
      'SELECT id, user_id FROM orders',
    );
    for (const userId of [ALICE, BOB]) {
      const own = owners.filter((order) => order.user_id === userId).map((order) => order.id);
      const listed = (await listOrders(userId, '?limit=100')).map((order) => order.id);
      expect(own).toHaveLength(20);
      expect(listed.toSorted()).toEqual(own.toSorted());
    }
    expect(await listOrders(NEWCOMER)).toEqual([]);
  });

  it('sorts newest first and breaks ties by id', async () => {
    const orders = await listOrders(ALICE);
    const expected = orders.toSorted(
      (a, b) => Date.parse(String(b.createdAt)) - Date.parse(String(a.createdAt)) || b.id - a.id,
    );
    expect(new Set(orders.map((order) => order.createdAt)).size).toBeLessThan(orders.length);
    expect(orders).toEqual(expected);
  });

  it('returns items with product names', async () => {
    const [order] = await listOrders(ALICE, '?limit=1');
    expect(order?.items).toEqual([
      { productId: 1, productName: 'Cup', quantity: 1, unitPriceCents: 1000 },
      { productId: 2, productName: 'Lamp', quantity: 1, unitPriceCents: 2500 },
    ]);
  });

  it('takes the newest orders when limited', async () => {
    const all = await listOrders(ALICE, '?limit=100');
    expect(await listOrders(ALICE, '?limit=5')).toEqual(all.slice(0, 5));
  });

  it('limits to 20 by default', async () => {
    await dataSource.query('UPDATE orders SET user_id = $1', [ALICE]);
    expect(await listOrders(ALICE)).toHaveLength(20);
  });

  it('filters by status', async () => {
    const all = await listOrders(BOB, '?limit=100');
    await dataSource.query(`UPDATE orders SET status = 'paid' WHERE id = $1`, [all[3]?.id]);
    const paid = await listOrders(BOB, '?status=paid');
    expect(paid.map((order) => order.id)).toEqual([all[3]?.id]);
  });

  it('runs the same number of SQL statements for any number of orders', async () => {
    const logQuery = vi.spyOn(dataSource.logger, 'logQuery');
    const statementsFor = async (limit: number) => {
      logQuery.mockClear();
      expect(await listOrders(ALICE, `?limit=${limit}`)).toHaveLength(limit);
      return logQuery.mock.calls.length;
    };
    expect(await statementsFor(1)).toBe(3);
    expect(await statementsFor(20)).toBe(3);
    logQuery.mockRestore();
  });

  it.each(['?limit=0', '?limit=101', '?limit=abc', '?limit=1.5', '?status=unknown', '?foo=1'])(
    'rejects %s',
    async (query) => {
      await http().get(`/api/users/orders${query}`).set('X-User-Id', '1').expect(400);
    },
  );

  it('requires a valid and existing user', async () => {
    await http().get('/api/users/orders').expect(400);
    await http().get('/api/users/orders').set('X-User-Id', 'abc').expect(400);
    await http().get('/api/users/orders').set('X-User-Id', '999').expect(404);
  });
});

describe('POST /api/orders', () => {
  it('creates an order with prices from the database and takes stock', async () => {
    const response = await createOrder(NEWCOMER, [
      { productId: 2, quantity: 1 },
      { productId: 1, quantity: 2 },
      { productId: 1, quantity: 1 },
    ]).expect(201);

    const order = response.body as OrderView;
    expect(order).toMatchObject({
      status: 'new',
      totalCents: 3 * 1000 + 2500,
      items: [
        { productId: 1, productName: 'Cup', quantity: 3, unitPriceCents: 1000 },
        { productId: 2, productName: 'Lamp', quantity: 1, unitPriceCents: 2500 },
      ],
    });
    expect(await stockOf(1)).toBe(7);
    expect(await stockOf(2)).toBe(4);
    expect(await listOrders(NEWCOMER)).toEqual([order]);
  });

  it('refuses a price sent by the client', async () => {
    await createOrder(ALICE, [{ productId: 1, quantity: 1, unitPriceCents: 1 }]).expect(400);
  });

  it('changes nothing when one of the products is short', async () => {
    const before = await countOrders();
    const response = await createOrder(ALICE, [
      { productId: 1, quantity: 1 },
      { productId: 2, quantity: 6 },
    ]).expect(409);

    expect(response.body).toMatchObject({
      code: 'OUT_OF_STOCK',
      items: [{ productId: 2, requested: 6, available: 5 }],
    });
    expect(await stockOf(1)).toBe(10);
    expect(await countOrders()).toBe(before);
  });

  it('answers 404 for an unknown product', async () => {
    const response = await createOrder(ALICE, [{ productId: 77, quantity: 1 }]).expect(404);
    expect(response.body).toMatchObject({ code: 'PRODUCT_NOT_FOUND', productIds: [77] });
  });

  it.each([
    [[]],
    [[{ productId: 1, quantity: 0 }]],
    [[{ productId: 1, quantity: 1.5 }]],
    [[{ productId: '1', quantity: 1 }]],
    [[{ quantity: 1 }]],
    [[[]]],
    [[[{ productId: 1, quantity: 1 }]]],
    [
      [
        { productId: 1, quantity: 60 },
        { productId: 1, quantity: 60 },
      ],
    ],
  ])('rejects items %j', async (items) => {
    await createOrder(ALICE, items).expect(400);
  });

  it('never oversells under concurrent purchases', async () => {
    const before = await countOrders();
    const responses = await Promise.all(
      Array.from({ length: 30 }, (_, index) =>
        // Opposite item order in half of the requests would deadlock without ordered locking.
        createOrder(1 + (index % 3), [
          { productId: 1 + (index % 2), quantity: 1 },
          { productId: 2 - (index % 2), quantity: 1 },
        ]),
      ),
    );
    const statuses = responses.map((response) => response.status);
    expect(statuses.filter((status) => status === 201)).toHaveLength(5);
    expect(statuses.filter((status) => status === 409)).toHaveLength(25);
    expect(await stockOf(1)).toBe(5);
    expect(await stockOf(2)).toBe(0);
    expect(await countOrders()).toBe(before + 5);
  });
});

describe('products, users, health', () => {
  it('pages through products, newest first', async () => {
    await dataSource.query(`UPDATE products SET created_at = '2026-01-01' WHERE id <> 1`);
    await dataSource.query(`UPDATE products SET created_at = '2026-01-02' WHERE id = 1`);
    const first = await http().get('/api/products?limit=2').expect(200);
    expect(first.body).toMatchObject({
      items: [{ id: 1 }, { id: 3 }],
      page: 1,
      limit: 2,
      total: 3,
      hasNext: true,
    });
    const second = await http().get('/api/products?limit=2&page=2').expect(200);
    expect(second.body).toMatchObject({ items: [{ id: 2 }], page: 2, total: 3, hasNext: false });
    const beyond = await http().get('/api/products?limit=2&page=3').expect(200);
    expect(beyond.body).toMatchObject({ items: [], page: 3, total: 3, hasNext: false });
  });

  it.each(['?page=0', '?page=1.5', '?page=abc', '?limit=0', '?limit=101', '?foo=1'])(
    'rejects the catalog address %s',
    async (query) => {
      await http().get(`/api/products${query}`).expect(400);
    },
  );

  it('returns one product or a clear error', async () => {
    const response = await http().get('/api/products/2').expect(200);
    expect(response.body).toMatchObject({ id: 2, name: 'Lamp', priceCents: 2500, stock: 5 });
    await http().get('/api/products/77').expect(404);
    for (const id of ['abc', '0x10', '1e0', '0', '-1', '99999999999999999999']) {
      await http().get(`/api/products/${id}`).expect(400);
    }
  });

  it('returns the current user', async () => {
    const response = await http().get('/api/users/me').set('X-User-Id', '2').expect(200);
    expect(response.body).toMatchObject({ id: 2, name: 'Bob', email: 'bob@example.com' });
  });

  it('reports health and returns the request id', async () => {
    const response = await http().get('/api/health').set('X-Request-Id', 'test-1').expect(200);
    expect(response.headers['x-request-id']).toBe('test-1');
  });

  it('labels metrics with the route pattern and hides unknown paths', async () => {
    await http().get('/api/products/2').expect(200);
    await http().get('/api/nope').expect(404);
    const metrics = await registry.getSingleMetricAsString('http_request_duration_seconds');
    expect(metrics).toContain('route="/api/products/:id"');
    expect(metrics).toContain('route="unmatched"');
    expect(metrics).not.toContain('route="*');
  });
});
