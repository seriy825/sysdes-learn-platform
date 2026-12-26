import { isDeepStrictEqual } from 'node:util';
import type { DataSource } from 'typeorm';
import type { OrderStatus } from '../orders/order.entity.js';
import { type LoadResult, runLoad } from './lib/load-test.js';
import type { CheckReport, CheckResult } from './lib/report.js';
import {
  type CheckContext,
  checkOrderCreation,
  countUsers,
  EMPTY_USER,
  getOrders,
  HEAVY_USER,
  latencyResult,
  ORDINARY_USER,
  randomUser,
} from './lib/shop.js';

const MAX_STATEMENTS = 5;
const REPEATS = 5;
const P95_THRESHOLD_MS = 150;
const LOAD = { concurrency: 5, seconds: 10 };

interface ListRequest {
  userId: number;
  limit: number;
  status?: OrderStatus;
}

const COMPARED_REQUESTS: ListRequest[] = [
  { userId: HEAVY_USER, limit: 20 },
  { userId: HEAVY_USER, limit: 100 },
  { userId: HEAVY_USER, limit: 20, status: 'cancelled' },
  { userId: ORDINARY_USER, limit: 20 },
  { userId: EMPTY_USER, limit: 20 },
];

export async function runChecks(context: CheckContext): Promise<CheckReport> {
  const { apiUrl } = context;
  const userCount = await countUsers(context);

  console.log('Comparing responses with the database...');
  const response = await correctResponse(context);

  console.log('Counting SQL statements...');
  const statements = [
    await statementsPerRequest(context, 20),
    await statementsPerRequest(context, 100),
  ];

  console.log(`Applying load: ${LOAD.concurrency} parallel requests, ${LOAD.seconds} s...`);
  const forEveryone = (index: number) =>
    getOrders(apiUrl, randomUser(index, userCount), 'limit=20');
  await runLoad(forEveryone, { ...LOAD, seconds: 2 });
  const everyone = await runLoad(forEveryone, LOAD);
  const heavy = await runLoad(() => getOrders(apiUrl, HEAVY_USER, 'limit=20'), LOAD);

  console.log('Checking that an order can be created...\n');
  return {
    results: [
      ...statements,
      response,
      fastEnough('p95 under load, random users', everyone),
      fastEnough('p95 under load, heavy user', heavy),
      await checkOrderCreation(context),
    ],
  };
}

/** Other activity can only add statements, so the smallest count belongs to the request alone. */
async function statementsPerRequest(
  { dataSource, apiUrl }: CheckContext,
  limit: number,
): Promise<CheckResult> {
  const counts: number[] = [];
  for (let repeat = 0; repeat < REPEATS; repeat += 1) {
    const before = await countStatements(dataSource);
    const response = await getOrders(apiUrl, HEAVY_USER, `limit=${limit}`);
    await response.arrayBuffer();
    counts.push((await countStatements(dataSource)) - before);
  }
  const count = Math.min(...counts);
  return {
    title: `SQL statements for one request, heavy user, limit=${limit}`,
    passed: count <= MAX_STATEMENTS,
    detail: `Statements: ${count}, including the user lookup (up to ${MAX_STATEMENTS} allowed).`,
    hint: 'Send one request yourself and look at the calls column: make reset-stats, curl, make top-queries. Which statements run more than once, and what does their number depend on?',
  };
}

async function countStatements(dataSource: DataSource): Promise<number> {
  const [row] = await dataSource.query<{ calls: string }[]>(`
    SELECT coalesce(sum(calls), 0) AS calls
    FROM pg_stat_statements
    WHERE dbid = (SELECT oid FROM pg_database WHERE datname = current_database())
      AND query !~ 'pg_stat_statements'
  `);
  return Number(row?.calls);
}

async function correctResponse(context: CheckContext): Promise<CheckResult> {
  const problems: string[] = [];
  for (const request of COMPARED_REQUESTS) {
    const problem = await findDifference(context, request);
    if (problem) problems.push(problem);
  }
  return {
    title: 'The response contains the right orders and items',
    passed: problems.length === 0,
    detail:
      problems.length === 0
        ? 'Orders, items, their order, names, quantities and prices match the database: heavy user with 20 and 100 orders and with a filter by status, ordinary user, user without orders.'
        : problems.join('\n   '),
    hint: 'The API must answer exactly as it did at the start of the lesson. Compare the number of orders, the number of items in each and their order.',
  };
}

async function findDifference(
  { dataSource, apiUrl }: CheckContext,
  { userId, limit, status }: ListRequest,
): Promise<string | null> {
  const query = `limit=${limit}${status ? `&status=${status}` : ''}`;
  const name = `User ${userId}, ${query}`;
  const expected = await expectedOrders(dataSource, { userId, limit, status });
  if (userId !== EMPTY_USER && expected.length === 0) {
    throw new Error(`User ${userId} has no orders. Create the data again: make reset.`);
  }

  const response = await getOrders(apiUrl, userId, query);
  if (!response.ok) return `${name}: the API returned ${response.status}.`;
  const { items: actual } = (await response.json()) as { items: { id: number }[] };
  if (actual.length !== expected.length) {
    return `${name}: ${actual.length} orders in the response, expected ${expected.length}.`;
  }
  const index = expected.findIndex(
    (order, position) => !isDeepStrictEqual(order, actual[position]),
  );
  return index === -1
    ? null
    : `${name}: position ${index + 1} differs.\n   Expected ${JSON.stringify(expected[index])}\n   Received ${JSON.stringify(actual[index])}`;
}

async function expectedOrders(
  dataSource: DataSource,
  { userId, limit, status }: ListRequest,
): Promise<unknown[]> {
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
    WHERE o.user_id = $1 AND ($2::text IS NULL OR o.status = $2)
    ORDER BY o.created_at DESC, o.id DESC
    LIMIT $3
  `,
    [userId, status ?? null, limit],
  );
  // The same conversion that the API response went through, for example of dates.
  return JSON.parse(JSON.stringify(rows)) as unknown[];
}

function fastEnough(title: string, load: LoadResult): CheckResult {
  const result = latencyResult(title, load, P95_THRESHOLD_MS);
  return load.failures > 0
    ? result
    : {
        ...result,
        hint: 'Compare the time of one request with the time of the statements it runs in make top-queries. Where does the rest go?',
      };
}
