import { parseArgs } from 'node:util';
import { AbstractLogger } from 'typeorm';
import { parseId } from '../common/parse-id.js';
import { ORDER_STATUSES } from '../orders/order.entity.js';
import { OrdersService } from '../orders/orders.service.js';
import { User } from '../users/user.entity.js';
import { run } from './run.js';

const { values } = parseArgs({
  options: {
    user: { type: 'string', default: '1' },
    limit: { type: 'string', default: '20' },
    status: { type: 'string', default: '' },
  },
});

class StatementRecorder extends AbstractLogger {
  /** Every distinct SELECT with the parameters of its first run. */
  readonly statements = new Map<string, unknown[]>();

  override logQuery(sql: string, parameters: unknown[] = []): void {
    if (/^\s*(select|with)\b/i.test(sql) && !this.statements.has(sql)) {
      this.statements.set(sql, parameters);
    }
  }

  protected writeLog(): void {}
}

await run(async (dataSource) => {
  const userId = parseId(values.user);
  const limit = parseId(values.limit);
  const status = ORDER_STATUSES.find((known) => known === values.status);
  if (userId === null || limit === null || (values.status !== '' && !status)) {
    throw new Error(`Expected --user <id> --limit <n> --status <${ORDER_STATUSES.join('|')}>`);
  }
  const { manager } = dataSource;
  if (!(await manager.existsBy(User, { id: userId }))) {
    throw new Error(`User ${userId} does not exist. If the database is empty, run make seed.`);
  }

  const recorder = new StatementRecorder();
  const { logger } = dataSource;
  dataSource.logger = recorder;
  await new OrdersService(dataSource).latest({ userId, limit, status });
  dataSource.logger = logger;

  console.log('The statements of "My orders", each distinct one once, with its first parameters.');
  let number = 0;
  for (const [sql, parameters] of recorder.statements) {
    const rows = await dataSource.query<{ 'QUERY PLAN': string }[]>(
      `EXPLAIN (ANALYZE, BUFFERS) ${sql}`,
      parameters,
    );
    number += 1;
    console.log(
      `\n=== Statement ${number}\n${sql}\n-- parameters: ${JSON.stringify(parameters)}\n`,
    );
    console.log(rows.map((row) => row['QUERY PLAN']).join('\n'));
  }
});
