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

  console.log('Читаю планы запросов...');
  const ordinary = await plansFor(dataSource, { userId: ORDINARY_USER, limit: LIMIT });
  const heavy = await plansFor(dataSource, { userId: HEAVY_USER, limit: LIMIT });
  const filtered = await plansFor(dataSource, {
    userId: HEAVY_USER,
    limit: LIMIT,
    status: 'cancelled',
  });
  const plans = [ordinary, heavy, filtered];

  console.log(`Даю нагрузку: ${LOAD.concurrency} параллельных запросов, ${LOAD.seconds} с...`);
  const forEveryone = (index: number) =>
    getOrders(apiUrl, randomUser(index, userCount), `limit=${LIMIT}`);
  await runLoad(forEveryone, { ...LOAD, seconds: 2 });
  const everyone = await runLoad(forEveryone, LOAD);
  const heavyOnly = await runLoad(() => getOrders(apiUrl, HEAVY_USER, `limit=${LIMIT}`), LOAD);

  console.log('Проверяю создание заказа...\n');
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
      latencyResult('p95 под нагрузкой, случайные пользователи', everyone, P95_THRESHOLD_MS),
      latencyResult('p95 под нагрузкой, тяжёлый пользователь', heavyOnly, P95_THRESHOLD_MS),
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
    throw new Error(
      `У пользователя ${filter.userId} нет заказов. Пересоздайте данные: make reset.`,
    );
  }
  return {
    orders: await summarizePlan(query),
    items: await summarizePlan(orderItemsQuery(manager, orderIds)),
  };
}

function noSeqScan(table: string, plans: PlanSummary[]): CheckResult {
  const passed = plans.every((plan) => !plan.sequentiallyScanned.has(table));
  return {
    title: `Таблица ${table} не читается целиком`,
    passed,
    detail: passed
      ? 'Seq Scan в планах тяжёлого и обычного пользователя нет.'
      : `В плане есть Seq Scan по ${table}.`,
    hint: `Посмотрите make explain: по какому условию запрос ищет строки в ${table} и что помогло бы найти их без полного чтения?`,
  };
}

function fewPages(heavy: PlanSummary, filtered: PlanSummary): CheckResult {
  return {
    title: 'Для тяжёлого пользователя база читает немного страниц',
    passed: Math.max(heavy.pages, filtered.pages) <= MAX_PAGES,
    detail: `Чтобы найти ${LIMIT} заказов, прочитано страниц по 8 КБ: ${heavy.pages}, с фильтром по статусу cancelled: ${filtered.pages} (допустимо до ${MAX_PAGES}).`,
    hint: 'Найти строки пользователя мало, их ещё нужно отдать «сначала новые». Сравните Buffers и шаги плана для тяжёлого и обычного пользователя: make explain USER_ID=1 и USER_ID=2.',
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
    return '\nЦена решения\n  Дополнительных индексов на orders и order_items нет.';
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
      : '  ⚠️ INVALID: построение не завершилось, удалите и создайте заново';
    return `  ${size.padStart(8)}  ${name}: ${definition.replace(/^.* USING /, '')}${warning}`;
  });
  return [
    '\nЦена решения',
    ...lines,
    `  Всего добавлено ${total?.added} к таблицам на ${total?.tables}.`,
    '  Каждый INSERT в эти таблицы теперь обновляет и эти индексы. Все ли они нужны?',
  ].join('\n');
}
