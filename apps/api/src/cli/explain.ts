import { parseArgs } from 'node:util';
import type { SelectQueryBuilder } from 'typeorm';
import { parseId } from '../common/parse-id.js';
import dataSource from '../database/data-source.js';
import { latestOrdersQuery, orderItemsQuery } from '../orders/order-queries.js';
import { ORDER_STATUSES } from '../orders/order.entity.js';

const { values } = parseArgs({
  options: {
    user: { type: 'string', default: '1' },
    limit: { type: 'string', default: '20' },
    status: { type: 'string', default: '' },
  },
});

const userId = parseId(values.user);
const limit = parseId(values.limit);
const status = ORDER_STATUSES.find((known) => known === values.status);
if (userId === null || limit === null || (values.status !== '' && !status)) {
  console.error(`Ожидаю --user <id> --limit <n> --status <${ORDER_STATUSES.join('|')}>`);
  process.exit(1);
}

async function explain(title: string, query: SelectQueryBuilder<object>): Promise<void> {
  const [sql, parameters] = query.getQueryAndParameters();
  const rows = await dataSource.query<{ 'QUERY PLAN': string }[]>(
    `EXPLAIN (ANALYZE, BUFFERS) ${sql}`,
    parameters,
  );
  console.log(`\n=== ${title}\n${sql}\n-- параметры: ${JSON.stringify(parameters)}\n`);
  console.log(rows.map((row) => row['QUERY PLAN']).join('\n'));
}

await dataSource.initialize();
try {
  const { manager } = dataSource;
  const ordersQuery = latestOrdersQuery(manager, { userId, limit, status });
  await explain('Запрос 1: последние заказы пользователя', ordersQuery);

  const orderIds = (await ordersQuery.getMany()).map((order) => order.id);
  if (orderIds.length === 0) {
    console.log('\nЗаказов нет, поэтому второй запрос API не выполняет.');
  } else {
    await explain('Запрос 2: товары этих заказов', orderItemsQuery(manager, orderIds));
  }
} finally {
  await dataSource.destroy();
}
