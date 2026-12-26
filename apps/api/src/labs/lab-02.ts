import type { DataSource } from 'typeorm';
import { latestOrdersQuery, orderItemsQuery } from '../orders/order-queries.js';
import { OrderItem } from '../orders/order-item.entity.js';
import { Order } from '../orders/order.entity.js';
import type { OrderView } from '../orders/orders.service.js';
import { Product } from '../products/product.entity.js';
import { User } from '../users/user.entity.js';
import { type LoadResult, runLoad } from './load-test.js';
import { type PlanSummary, summarizePlan } from './query-plan.js';
import type { CheckResult } from './report.js';

// The seed reserves these users: many orders, a dozen orders, no orders.
const HEAVY_USER = 1;
const ORDINARY_USER = 2;
const EMPTY_USER = 3;

const LIMIT = 20;
const MAX_ROWS_PROCESSED = 50 * LIMIT;
const P95_THRESHOLD_MS = 200;
const LOAD = { concurrency: 10, seconds: 10 };

export async function checkLab02(dataSource: DataSource, apiUrl: string): Promise<CheckResult[]> {
  const userCount = await dataSource.manager.count(User);
  if (userCount === 0) throw new Error('В базе нет данных. Сначала выполните make seed.');

  console.log('Читаю планы запросов...');
  const heavy = await plansFor(dataSource, HEAVY_USER);
  const ordinary = await plansFor(dataSource, ORDINARY_USER);

  console.log(`Даю нагрузку: ${LOAD.concurrency} параллельных запросов, ${LOAD.seconds} с...`);
  const getOrders = (userId: number) =>
    fetch(`${apiUrl}/api/users/orders?limit=${LIMIT}`, {
      headers: { 'X-User-Id': String(userId) },
    });
  // The multiplier spreads consecutive requests over the whole range of users.
  const randomUser = (index: number) => 1 + ((index * 7919 + 101) % userCount);
  await runLoad((index) => getOrders(randomUser(index)), { ...LOAD, seconds: 2 });
  const everyone = await runLoad((index) => getOrders(randomUser(index)), LOAD);
  const heavyOnly = await runLoad(() => getOrders(HEAVY_USER), LOAD);

  console.log('Проверяю создание заказа...\n');
  const write = await checkWritePath(dataSource, apiUrl);

  return [
    noSeqScan('orders', [heavy.orders, ordinary.orders]),
    noSeqScan('order_items', [heavy.items, ordinary.items]),
    {
      title: 'Для тяжёлого пользователя база не перебирает всю его историю',
      passed: heavy.orders.maxRowsProcessed <= MAX_ROWS_PROCESSED,
      detail: `Чтобы отдать ${LIMIT} заказов, один шаг плана обработал строк: ${heavy.orders.maxRowsProcessed} (допустимо до ${MAX_ROWS_PROCESSED}).`,
      hint: 'Найти строки пользователя мало, их ещё нужно отдать «сначала новые». Сравните шаги плана для тяжёлого и обычного пользователя: make explain USER_ID=1 и USER_ID=2.',
    },
    latency('p95 под нагрузкой, случайные пользователи', everyone),
    latency('p95 под нагрузкой, тяжёлый пользователь', heavyOnly),
    write,
  ];
}

async function plansFor(dataSource: DataSource, userId: number) {
  const { manager } = dataSource;
  const query = latestOrdersQuery(manager, { userId, limit: LIMIT });
  const orderIds = (await query.getMany()).map((order) => order.id);
  if (orderIds.length === 0) {
    throw new Error(`У демо-пользователя ${userId} нет заказов. Пересоздайте данные: make reset.`);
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

function latency(title: string, { requests, failures, p95 }: LoadResult): CheckResult {
  return {
    title,
    passed: failures === 0 && p95 <= P95_THRESHOLD_MS,
    detail: `p95 = ${p95.toFixed(1)} мс при пороге ${P95_THRESHOLD_MS} мс, запросов: ${requests}, ошибок: ${failures}.`,
    hint:
      failures > 0
        ? 'API отвечает ошибками. Посмотрите docker compose logs api.'
        : 'Найдите самый дорогой запрос через make top-queries и посмотрите его план.',
  };
}

async function checkWritePath(dataSource: DataSource, apiUrl: string): Promise<CheckResult> {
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
    const listed = await fetch(`${apiUrl}/api/users/orders?limit=1`, { headers });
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

export async function printIndexCost(dataSource: DataSource): Promise<void> {
  const indexes = await dataSource.query<
    { name: string; table: string; definition: string; size: string; valid: boolean }[]
  >(`
    SELECT i.relname AS name, t.relname AS table, pg_get_indexdef(i.oid) AS definition,
           pg_size_pretty(pg_relation_size(i.oid)) AS size, x.indisvalid AS valid
    FROM pg_index AS x
    JOIN pg_class AS i ON i.oid = x.indexrelid
    JOIN pg_class AS t ON t.oid = x.indrelid
    WHERE t.relnamespace = 'public'::regnamespace
      AND t.relname IN ('orders', 'order_items')
      AND NOT EXISTS (SELECT 1 FROM pg_constraint AS c WHERE c.conindid = x.indexrelid)
    ORDER BY t.relname, i.relname
  `);
  const [total] = await dataSource.query<{ added: string; tables: string }[]>(`
    SELECT pg_size_pretty(coalesce(sum(pg_relation_size(x.indexrelid)), 0)) AS added,
           pg_size_pretty(pg_table_size('orders') + pg_table_size('order_items')) AS tables
    FROM pg_index AS x
    WHERE x.indrelid IN ('orders'::regclass, 'order_items'::regclass)
      AND NOT EXISTS (SELECT 1 FROM pg_constraint AS c WHERE c.conindid = x.indexrelid)
  `);

  console.log('\nЦена решения');
  if (indexes.length === 0) {
    console.log('  Дополнительных индексов на orders и order_items нет.');
    return;
  }
  for (const { name, size, definition, valid } of indexes) {
    const warning = valid
      ? ''
      : '  ⚠️ INVALID: построение не завершилось, удалите и создайте заново';
    console.log(
      `  ${size.padStart(8)}  ${name}: ${definition.replace(/^.* USING /, '')}${warning}`,
    );
  }
  console.log(`  Всего добавлено ${total?.added} к таблицам на ${total?.tables}.`);
  console.log('  Каждый INSERT в эти таблицы теперь обновляет и эти индексы. Все ли они нужны?');
}
