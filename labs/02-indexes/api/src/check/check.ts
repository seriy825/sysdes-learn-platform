import type { DataSource } from 'typeorm';
import {
  latestOrdersQuery,
  type LatestOrdersFilter,
  orderItemsQuery,
} from '../orders/order-queries.js';
import { runLoad } from './lib/load-test.js';
import { type PlanSummary, summarizePlan } from './lib/query-plan.js';
import type { CheckReport, CheckResult } from './lib/report.js';
import {
  type CheckContext,
  checkOrderCreation,
  countUsers,
  getOrders,
  HEAVY_USER,
  latencyResult,
  ORDINARY_USER,
  randomUser,
} from './lib/shop.js';

const LIMIT = 20;
const MAX_PAGES = 2000;
const P95_THRESHOLD_MS = 200;
const LOAD = { concurrency: 10, seconds: 10 };

export async function runChecks(context: CheckContext): Promise<CheckReport> {
  const { dataSource, apiUrl } = context;
  const userCount = await countUsers(context);

  console.log('Reading query plans...');
  const ordinary = await plansFor(dataSource, { userId: ORDINARY_USER, limit: LIMIT });
  const heavy = await plansFor(dataSource, { userId: HEAVY_USER, limit: LIMIT });
  const filtered = await plansFor(dataSource, {
    userId: HEAVY_USER,
    limit: LIMIT,
    status: 'cancelled',
  });
  const plans = [ordinary, heavy, filtered];

  console.log(`Applying load: ${LOAD.concurrency} parallel requests, ${LOAD.seconds} s...`);
  const forEveryone = (index: number) =>
    getOrders(apiUrl, randomUser(index, userCount), `limit=${LIMIT}`);
  await runLoad(forEveryone, { ...LOAD, seconds: 2 });
  const everyone = await runLoad(forEveryone, LOAD);
  const heavyOnly = await runLoad(() => getOrders(apiUrl, HEAVY_USER, `limit=${LIMIT}`), LOAD);

  console.log('Checking that an order can be created...\n');
  const write = await checkOrderCreation(context);

  return {
    results: [
      noSeqScan(
        'orders',
        plans.map((plan) => plan.orders),
      ),
      noSeqScan(
        'order_items',
        plans.map((plan) => plan.items),
      ),
      fewPages(heavy.orders, filtered.orders),
      latencyResult('p95 under load, random users', everyone, P95_THRESHOLD_MS),
      latencyResult('p95 under load, heavy user', heavyOnly, P95_THRESHOLD_MS),
      write,
    ],
    epilogue: await describeIndexCost(dataSource),
  };
}

async function plansFor(dataSource: DataSource, filter: LatestOrdersFilter) {
  const { manager } = dataSource;
  const query = latestOrdersQuery(manager, filter);
  const orderIds = (await query.getMany()).map((order) => order.id);
  if (orderIds.length === 0) {
    throw new Error(`User ${filter.userId} has no orders. Create the data again: make reset.`);
  }
  return {
    orders: await summarizePlan(query),
    items: await summarizePlan(orderItemsQuery(manager, orderIds)),
  };
}

function noSeqScan(table: string, plans: PlanSummary[]): CheckResult {
  const passed = plans.every((plan) => !plan.sequentiallyScanned.has(table));
  return {
    title: `Table ${table} is not read in full`,
    passed,
    detail: passed
      ? 'There is no Seq Scan in the plans of the heavy and the ordinary user.'
      : `The plan contains a Seq Scan on ${table}.`,
    hint: `Look at make explain: which condition does the query use to find rows in ${table}, and what would help to find them without reading the whole table?`,
  };
}

function fewPages(heavy: PlanSummary, filtered: PlanSummary): CheckResult {
  return {
    title: 'The database reads few pages for the heavy user',
    passed: Math.max(heavy.pages, filtered.pages) <= MAX_PAGES,
    detail: `Pages of 8 KB read to find ${LIMIT} orders: ${heavy.pages}, with a filter by status cancelled: ${filtered.pages} (up to ${MAX_PAGES} allowed).`,
    hint: 'Finding the rows of the user is not enough, they must also be returned newest first. Compare Buffers and the plan steps for the heavy and the ordinary user: make explain USER_ID=1 and USER_ID=2.',
  };
}

async function describeIndexCost(dataSource: DataSource): Promise<string> {
  const indexes = await dataSource.query<
    { name: string; definition: string; size: string; valid: boolean }[]
  >(`
    SELECT i.relname AS name, pg_get_indexdef(i.oid) AS definition,
           pg_size_pretty(pg_relation_size(i.oid)) AS size, x.indisvalid AS valid
    FROM pg_index AS x
    JOIN pg_class AS i ON i.oid = x.indexrelid
    WHERE x.indrelid IN ('orders'::regclass, 'order_items'::regclass)
      AND NOT EXISTS (SELECT 1 FROM pg_constraint AS c WHERE c.conindid = x.indexrelid)
    ORDER BY i.relname
  `);
  if (indexes.length === 0) {
    return '\nThe price of the solution\n  There are no additional indexes on orders and order_items.';
  }
  const [total] = await dataSource.query<{ added: string; tables: string }[]>(`
    SELECT pg_size_pretty(sum(pg_relation_size(x.indexrelid))) AS added,
           pg_size_pretty(pg_table_size('orders') + pg_table_size('order_items')) AS tables
    FROM pg_index AS x
    WHERE x.indrelid IN ('orders'::regclass, 'order_items'::regclass)
      AND NOT EXISTS (SELECT 1 FROM pg_constraint AS c WHERE c.conindid = x.indexrelid)
  `);
  const lines = indexes.map(({ name, size, definition, valid }) => {
    const warning = valid
      ? ''
      : '  ⚠️ INVALID: the build did not finish, drop it and create it again';
    return `  ${size.padStart(8)}  ${name}: ${definition.replace(/^.* USING /, '')}${warning}`;
  });
  return [
    '\nThe price of the solution',
    ...lines,
    `  Total: ${total?.added} added to tables of ${total?.tables}.`,
    '  Every INSERT into these tables now updates these indexes too. Are they all needed?',
  ].join('\n');
}
