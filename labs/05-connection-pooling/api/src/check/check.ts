import { setTimeout as sleep } from 'node:timers/promises';
import type { QueryRunner } from 'typeorm';
import { type LoadResult, runLoad } from './lib/load-test.js';
import type { CheckReport, CheckResult } from './lib/report.js';
import {
  type CheckContext,
  checkOrderCreation,
  countUsers,
  EMPTY_USER,
  getOrders,
  HEAVY_USER,
  randomUser,
} from './lib/shop.js';

const REPLICAS = 4;
const CONNECTION_BUDGET = 20;
const LOAD = { concurrency: 200, seconds: 15 };
const P95_THRESHOLD_MS = 3000;
const BURST = 100;
const ANSWER_WITHIN_MS = 5000;
const RECOVER_WITHIN_MS = 15_000;
const READS_AFTER_RECOVERY = 40;
// Every seed profile has at least this many products.
const PRODUCTS = 2000;

export async function runChecks(context: CheckContext): Promise<CheckReport> {
  const { dataSource, apiUrl } = context;
  const userCount = await countUsers(context);
  // Taken before the load, because later there may be no free connection for the check.
  const connection = dataSource.createQueryRunner();
  await connection.connect();

  let results: CheckResult[];
  try {
    console.log(`Applying load: ${LOAD.concurrency} parallel requests, ${LOAD.seconds} s...`);
    const load = await loadWithMixedRequests(apiUrl, userCount, connection);
    console.log('Holding one product row, so that a few orders become slow...');
    const slowOrders = await holdOrders(apiUrl, connection);
    console.log(`Locking the products table and sending ${BURST} requests at once...`);
    const outage = await blockDatabase(apiUrl, connection);
    results = [
      noErrors(load),
      latency(load),
      connectionBudget(load),
      readsDuringSlowOrders(slowOrders),
      failFast(outage),
      recovery(outage),
      scaledOut(load),
    ];
  } finally {
    await connection.release();
  }

  console.log('Checking that an order can be created...\n');
  return { results: [...results, await checkOrderCreation(context)] };
}

interface MixedLoad extends LoadResult {
  /** How many responses came with each unexpected status. */
  unexpected: Map<string, number>;
  replicas: Set<string>;
  peakConnections: number;
}

async function loadWithMixedRequests(
  apiUrl: string,
  userCount: number,
  connection: QueryRunner,
): Promise<MixedLoad> {
  const unexpected = new Map<string, number>();
  const replicas = new Set<string>();
  const count = (outcome: string) => unexpected.set(outcome, (unexpected.get(outcome) ?? 0) + 1);

  const send = async (index: number): Promise<Response> => {
    const { response, expected } = await mixedRequest(apiUrl, index, userCount).catch(
      (error: unknown) => {
        count('no response');
        throw error;
      },
    );
    // The load balancer lists every replica it tried, the last one answered.
    const replica = response.headers.get('x-upstream')?.split(', ').at(-1);
    if (replica) replicas.add(replica);
    if (response.status !== expected) count(String(response.status));
    await response.arrayBuffer();
    return new Response(null, { status: response.status === expected ? 200 : 500 });
  };

  await runLoad(send, { ...LOAD, seconds: 3 });
  unexpected.clear();

  const peak = watchConnections(connection);
  const load = await runLoad(send, LOAD);
  return { ...load, unexpected, replicas, peakConnections: await peak.stop() };
}

async function mixedRequest(apiUrl: string, index: number, userCount: number) {
  const userId = randomUser(index, userCount);
  const productId = 1 + ((index * 7919) % PRODUCTS);
  const kind = index % 20;

  if (kind < 7) {
    const page = 1 + (index % 50);
    return { response: await fetch(`${apiUrl}/api/products?page=${page}`), expected: 200 };
  }
  if (kind < 12) {
    return { response: await fetch(`${apiUrl}/api/products/${productId}`), expected: 200 };
  }
  if (kind < 14) {
    const headers = { 'X-User-Id': String(userId) };
    return { response: await fetch(`${apiUrl}/api/users/me`, { headers }), expected: 200 };
  }
  if (kind < 18) {
    return { response: await getOrders(apiUrl, userId, 'limit=20'), expected: 200 };
  }
  if (kind < 19) {
    return { response: await getOrders(apiUrl, HEAVY_USER, 'limit=20'), expected: 200 };
  }
  return { response: await rejectedOrder(apiUrl, productId), expected: 404 };
}

/** The unknown second product makes the API roll its transaction back, so no data changes. */
function rejectedOrder(apiUrl: string, productId: number): Promise<Response> {
  return fetch(`${apiUrl}/api/orders`, {
    method: 'POST',
    headers: { 'X-User-Id': String(EMPTY_USER), 'Content-Type': 'application/json' },
    body: JSON.stringify({
      items: [
        { productId, quantity: 1 },
        { productId: Number.MAX_SAFE_INTEGER, quantity: 1 },
      ],
    }),
  });
}

/**
 * Samples the number of client connections of the whole server: all databases and users, except the
 * connection of this check and those from inside the database container (health check, make psql).
 */
function watchConnections(connection: QueryRunner): { stop: () => Promise<number> } {
  let running = true;
  const sampling = (async () => {
    let peak = 0;
    while (running) {
      const [row] = (await connection.query(`
        SELECT count(*)::integer AS count FROM pg_stat_activity
        WHERE backend_type = 'client backend' AND pid <> pg_backend_pid()
          AND client_addr IS NOT NULL AND NOT client_addr <<= '127.0.0.0/8'
      `)) as { count: number }[];
      peak = Math.max(peak, row?.count ?? 0);
      await sleep(50);
    }
    return peak;
  })();
  return {
    stop: () => {
      running = false;
      return sampling;
    },
  };
}

/**
 * Runs `action` while this connection holds a lock. If the process dies, PostgreSQL rolls the
 * transaction back and releases the lock.
 */
async function whileLocked<T>(
  connection: QueryRunner,
  lockSql: string,
  action: () => Promise<T>,
): Promise<T> {
  await connection.startTransaction();
  try {
    await connection.query(`SET LOCAL lock_timeout = '10s'`);
    await connection.query(`SET LOCAL idle_in_transaction_session_timeout = '60s'`);
    await connection.query(lockSql);
    return await action();
  } finally {
    await connection.rollbackTransaction();
  }
}

/** Returns the statuses of reads sent while one order per replica waits for a locked row. */
async function holdOrders(apiUrl: string, connection: QueryRunner): Promise<number[]> {
  const orders: Promise<unknown>[] = [];
  const statuses = await whileLocked(
    connection,
    'SELECT id FROM products WHERE id = 1 FOR UPDATE',
    async () => {
      for (let replica = 0; replica < REPLICAS; replica += 1) {
        // The load balancer sends consecutive requests to different replicas.
        orders.push(rejectedOrder(apiUrl, 1).catch(() => null));
        await sleep(100);
      }
      return Promise.all(
        Array.from({ length: BURST }, (_, index) =>
          statusOf(`${apiUrl}/api/products/${index + 1}`, ANSWER_WITHIN_MS),
        ),
      );
    },
  );
  await Promise.all(orders);
  return statuses;
}

interface Outage {
  answers: { status: number; elapsedMs: number }[];
  unanswered: number;
  recoveredAfterMs: number | null;
}

async function blockDatabase(apiUrl: string, connection: QueryRunner): Promise<Outage> {
  const answers: Outage['answers'] = [];
  let burst: Promise<void>[] = [];

  await whileLocked(connection, 'LOCK TABLE products IN ACCESS EXCLUSIVE MODE', async () => {
    const startedAt = performance.now();
    burst = Array.from({ length: BURST }, async (_, index) => {
      const status = await statusOf(`${apiUrl}/api/products/${index + 1}`);
      answers.push({ status, elapsedMs: performance.now() - startedAt });
    });
    await Promise.race([Promise.all(burst), sleep(ANSWER_WITHIN_MS)]);
  });

  const inTime = [...answers];
  return {
    answers: inTime,
    unanswered: BURST - inTime.length,
    recoveredAfterMs: await measureRecovery(apiUrl, burst),
  };
}

async function measureRecovery(apiUrl: string, burst: Promise<void>[]): Promise<number | null> {
  const releasedAt = performance.now();
  const elapsed = () => performance.now() - releasedAt;
  await Promise.race([Promise.all(burst), sleep(RECOVER_WITHIN_MS)]);

  // One read at a time: this is about coming back to work, not about load.
  let successes = 0;
  while (elapsed() < RECOVER_WITHIN_MS) {
    const status = await statusOf(`${apiUrl}/api/products/1`, ANSWER_WITHIN_MS);
    successes = status === 200 ? successes + 1 : 0;
    if (successes === READS_AFTER_RECOVERY) return elapsed();
    if (status !== 200) await sleep(250);
  }
  return null;
}

/** 0 when there is no response in time. */
async function statusOf(url: string, timeoutMs = 30_000): Promise<number> {
  try {
    const response = await fetch(url, { signal: AbortSignal.timeout(timeoutMs) });
    await response.arrayBuffer();
    return response.status;
  } catch {
    return 0;
  }
}

function noErrors({ requests, failures, unexpected }: MixedLoad): CheckResult {
  const byStatus = [...unexpected].map(([status, count]) => `${status}: ${count}`).join(', ');
  return {
    title: 'No errors under load',
    passed: failures === 0,
    detail: `Requests: ${requests}, errors: ${failures}${byStatus ? ` (${byStatus})` : ''}.`,
    hint: 'Find the first error in docker compose logs api. Who sent it, the API or PostgreSQL?',
  };
}

function latency({ requests, p95 }: MixedLoad): CheckResult {
  return {
    title: 'p95 under load',
    passed: p95 <= P95_THRESHOLD_MS,
    detail: `p95 = ${p95.toFixed(0)} ms, threshold ${P95_THRESHOLD_MS} ms, ${(requests / LOAD.seconds).toFixed(0)} requests per second.`,
    hint: 'Where does a request spend its time: in the database, or before it gets there?',
  };
}

function connectionBudget({ peakConnections }: MixedLoad): CheckResult {
  return {
    title: 'The API leaves connections for others',
    passed: peakConnections <= CONNECTION_BUDGET,
    detail: `Peak number of client connections in PostgreSQL: ${peakConnections}, budget ${CONNECTION_BUDGET}.`,
    hint: 'Migrations, backups, psql and a rolling deploy need connections too. Group pg_stat_activity by client_addr: who holds how many, and which setting decides that?',
  };
}

function readsDuringSlowOrders(statuses: number[]): CheckResult {
  const succeeded = statuses.filter((status) => status === 200).length;
  return {
    title: 'A few slow orders do not stop the shop',
    passed: succeeded === statuses.length,
    detail: `While one order per replica waited for a locked product, ${succeeded} of ${statuses.length} reads succeeded.`,
    hint: 'A transaction that waits keeps its connection. What is left on that replica for all the other requests?',
  };
}

function failFast({ answers, unanswered }: Outage): CheckResult {
  const refused = answers.filter(({ status }) => status === 503);
  const others = answers.length - refused.length;
  // The rest may hold a connection. How long such a request waits and how it ends is not judged.
  const needed = BURST - CONNECTION_BUDGET;
  const slowest = Math.max(0, ...refused.map(({ elapsedMs }) => elapsedMs));
  return {
    title: 'The API answers quickly when the database is blocked',
    passed: refused.length >= needed,
    detail:
      `Of ${BURST} requests, within ${ANSWER_WITHIN_MS / 1000} s: 503: ${refused.length} (at least ${needed} needed), ` +
      `other answers: ${others}, no answer: ${unanswered}.` +
      (refused.length > 0 ? ` The last 503 came after ${slowest.toFixed(0)} ms.` : ''),
    hint:
      unanswered > others
        ? 'More requests hang than there are connections in the budget. What are the others waiting for, and for how long may they wait?'
        : 'The status must tell the client that the service is overloaded for now and that a later retry makes sense. Which status does the API send, and who chooses it?',
  };
}

function recovery({ recoveredAfterMs }: Outage): CheckResult {
  const limit = RECOVER_WITHIN_MS / 1000;
  return {
    title: 'The API recovers when the database is available again',
    passed: recoveredAfterMs !== null,
    detail:
      recoveredAfterMs === null
        ? `${limit} s after the lock was released there are still errors or hanging requests.`
        : `${READS_AFTER_RECOVERY} reads in a row succeeded, ${recoveredAfterMs.toFixed(0)} ms after the lock was released.`,
    hint: 'Look at pg_stat_activity and docker compose logs api after the outage. Does every connection return to where it was taken from?',
  };
}

function scaledOut({ replicas }: MixedLoad): CheckResult {
  return {
    title: 'All replicas of the API take part',
    passed: replicas.size >= REPLICAS,
    detail: `Replicas that answered: ${replicas.size}, needed ${REPLICAS}.`,
    hint: 'The shop needs all its replicas. Look at docker compose ps and at the replicas in compose.yml.',
  };
}
