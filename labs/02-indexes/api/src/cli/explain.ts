import { parseArgs } from 'node:util';
import type { DataSource, SelectQueryBuilder } from 'typeorm';
import { parseId } from '../common/parse-id.js';
import { latestOrdersQuery, orderItemsQuery } from '../orders/order-queries.js';
import { ORDER_STATUSES } from '../orders/order.entity.js';
import { User } from '../users/user.entity.js';
import { run } from './run.js';

const { values } = parseArgs({
  options: {
    user: { type: 'string', default: '1' },
    limit: { type: 'string', default: '20' },
    status: { type: 'string', default: '' },
  },
});

async function explain(
  dataSource: DataSource,
  title: string,
  query: SelectQueryBuilder<object>,
): Promise<void> {
  const [sql, parameters] = query.getQueryAndParameters();
  const rows = await dataSource.query<{ 'QUERY PLAN': string }[]>(
    `EXPLAIN (ANALYZE, BUFFERS) ${sql}`,
    parameters,
  );
  console.log(`\n=== ${title}\n${sql}\n-- параметры: ${JSON.stringify(parameters)}\n`);
  console.log(rows.map((row) => row['QUERY PLAN']).join('\n'));
}

await run(async (dataSource) => {
  const userId = parseId(values.user);
  const limit = parseId(values.limit);
  const status = ORDER_STATUSES.find((known) => known === values.status);
  if (userId === null || limit === null || (values.status !== '' && !status)) {
    throw new Error(`Ожидаю --user <id> --limit <n> --status <${ORDER_STATUSES.join('|')}>`);
  }
  const { manager } = dataSource;
  if (!(await manager.existsBy(User, { id: userId }))) {
    throw new Error(`Пользователя ${userId} нет. Если база пустая, выполните make seed.`);
  }

  const ordersQuery = latestOrdersQuery(manager, { userId, limit, status });
  await explain(dataSource, 'Запрос 1: последние заказы пользователя', ordersQuery);

  const orderIds = (await ordersQuery.getMany()).map((order) => order.id);
  if (orderIds.length === 0) {
    console.log('\nЗаказов нет, поэтому второй запрос API не выполняет.');
  } else {
    await explain(dataSource, 'Запрос 2: товары этих заказов', orderItemsQuery(manager, orderIds));
  }
});
