import 'reflect-metadata';
import type { Server } from 'node:http';
import type { INestApplication } from '@nestjs/common';
import { Redis } from 'ioredis';
import request from 'supertest';
import { DataSource } from 'typeorm';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { loadConfig } from '../src/config/config.js';
import { startApp } from './start-app.js';

let app: INestApplication<Server>;
let dataSource: DataSource;

beforeAll(async () => {
  app = await startApp();
  dataSource = app.get(DataSource);
});

afterAll(() => app.close());

beforeEach(async () => {
  await app.get(Redis).flushall();
  await dataSource.query('TRUNCATE order_items, orders, products, users RESTART IDENTITY CASCADE');
  await dataSource.query(`INSERT INTO users (email, name) VALUES ('alice@example.com', 'Alice')`);
  await dataSource.query(`
    INSERT INTO products (name, description, price_cents, stock)
    SELECT 'Product ' || n, 'A product', 1000, 10 FROM generate_series(1, 8) AS n
  `);
});

const http = () => request(app.getHttpServer());

interface PageView {
  id: number;
  priceCents: number;
  stock: number;
  boughtTogether: { id: number; name: string }[];
}

async function openPage(id: number): Promise<PageView> {
  const response = await http().get(`/api/products/${id}`).expect(200);
  return response.body as PageView;
}

async function listProducts(): Promise<object[]> {
  const response = await http().get('/api/products').expect(200);
  return (response.body as { items: object[] }).items;
}

async function addOrder(productIds: number[]): Promise<void> {
  await dataSource.query(
    `WITH created AS (INSERT INTO orders (user_id, total_cents) VALUES (1, 1000) RETURNING id)
     INSERT INTO order_items (order_id, product_id, quantity, unit_price_cents)
     SELECT created.id, product_id, 1, 1000 FROM created, unnest($1::bigint[]) AS product_id`,
    [productIds],
  );
}

describe('GET /api/products/:id', () => {
  const boughtTogether = async (id: number) => (await openPage(id)).boughtTogether;

  it('lists up to four products from the same orders, frequent first, ties by id', async () => {
    await addOrder([1, 6, 7]);
    await addOrder([1, 7, 5]);
    await addOrder([4, 3, 1]);
    await addOrder([2, 8]);
    expect(await boughtTogether(1)).toEqual(
      [7, 3, 4, 5].map((id) => ({ id, name: `Product ${id}` })),
    );
    expect(await boughtTogether(8)).toEqual([{ id: 2, name: 'Product 2' }]);
  });

  it('returns an empty list for a product that nobody bought with others', async () => {
    await addOrder([1]);
    expect(await boughtTogether(1)).toEqual([]);
    expect(await boughtTogether(2)).toEqual([]);
  });
});

describe('PATCH /api/products/:id', () => {
  it('changes only the price of one product and returns it', async () => {
    const [first, second, ...others] = await listProducts();
    const response = await http().patch('/api/products/2').send({ priceCents: 1250 }).expect(200);

    const changed = { ...second, priceCents: 1250 };
    expect(response.body).toEqual(changed);
    expect(await listProducts()).toEqual([first, changed, ...others]);
    expect(await openPage(2)).toMatchObject(changed);
  });

  it('answers 404 for an unknown product', async () => {
    await http().patch('/api/products/77').send({ priceCents: 1250 }).expect(404);
  });

  it.each([
    {},
    { priceCents: 0 },
    { priceCents: -5 },
    { priceCents: 9.99 },
    { priceCents: '1250' },
    { priceCents: null },
    { priceCents: 100_000_001 },
    { priceCents: 1250, stock: 5 },
  ])('rejects %j', async (body) => {
    await http().patch('/api/products/2').send(body).expect(400);
    expect(await openPage(2)).toMatchObject({ priceCents: 1000, stock: 10 });
  });

  it('rejects an invalid id', async () => {
    await http().patch('/api/products/abc').send({ priceCents: 1250 }).expect(400);
  });
});

describe('Redis client', () => {
  it('is connected', async () => {
    expect(await app.get(Redis).ping()).toBe('PONG');
  });

  it('rejects at once when Redis is unreachable, while the app stays healthy', async () => {
    const isolated = await startApp({ CACHE_PORT: 1 });
    try {
      const startedAt = performance.now();
      await expect(isolated.get(Redis).ping()).rejects.toThrow();
      expect(performance.now() - startedAt).toBeLessThan(1000);
      await request(isolated.getHttpServer()).get('/api/health').expect(200);
    } finally {
      await isolated.close();
    }
  });

  it('disconnects when the app stops', async () => {
    const stopped = await startApp();
    const redis = stopped.get(Redis);
    await redis.ping();
    await stopped.close();
    await vi.waitFor(() => expect(redis.status).toBe('end'));
  });

  it('needs a valid address', () => {
    expect(() => loadConfig({ ...process.env, CACHE_HOST: '' })).toThrow('CACHE_HOST');
    expect(() => loadConfig({ ...process.env, CACHE_PORT: '0' })).toThrow('CACHE_PORT');
  });
});
