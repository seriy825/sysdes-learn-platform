import { runLoad } from './lib/load-test.js';
import { type CheckReport } from './lib/report.js';
import {
  type CheckContext,
  checkOrderCreation,
  countUsers,
  getOrders,
  HEAVY_USER,
  latencyResult,
  randomUser,
} from './lib/shop.js';

const P95_THRESHOLD_MS = 200;
const LOAD = { concurrency: 10, seconds: 5 };

/** The healthy shop: «my orders» is fast for everyone and orders can be created. */
export async function runChecks(context: CheckContext): Promise<CheckReport> {
  const { apiUrl } = context;
  const userCount = await countUsers(context);

  console.log(`Даю нагрузку: ${LOAD.concurrency} параллельных запросов, ${LOAD.seconds} с...`);
  const forEveryone = (index: number) =>
    getOrders(apiUrl, randomUser(index, userCount), 'limit=20');
  await runLoad(forEveryone, { ...LOAD, seconds: 2 });
  const everyone = await runLoad(forEveryone, LOAD);
  const heavy = await runLoad(() => getOrders(apiUrl, HEAVY_USER, 'limit=20'), LOAD);

  console.log('Проверяю создание заказа...\n');
  return {
    results: [
      latencyResult('p95 «Моих заказов», случайные пользователи', everyone, P95_THRESHOLD_MS),
      latencyResult('p95 «Моих заказов», тяжёлый пользователь', heavy, P95_THRESHOLD_MS),
      await checkOrderCreation(context),
    ],
  };
}
