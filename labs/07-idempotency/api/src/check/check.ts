import { spawn } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { resolve4 } from 'node:dns/promises';
import { once } from 'node:events';
import { setTimeout as sleep } from 'node:timers/promises';
import { isDeepStrictEqual } from 'node:util';
import { DataSource } from 'typeorm';
import type { CreateOrderItemDto } from '../orders/create-order.dto.js';
import { Order } from '../orders/order.entity.js';
import { Product } from '../products/product.entity.js';
import type { CheckReport, CheckResult } from './lib/report.js';
import { type CheckContext, checkOrderCreation, countUsers } from './lib/shop.js';

const PURCHASES = 50;
const PARALLEL = { keys: 5, requests: 20 };
const STOCK = 100_000;
/** After this time the API is considered stuck, not slow. */
const ANSWER_TIMEOUT_MS = 15_000;
/** The contract allows 10 s to recover from an attempt that broke midway. One more for the way. */
const RECOVERY_MS = 11_000;
/** Parallel requests are held this long at a locked product, so that they really overlap. */
const OVERLAP_MS = 500;
/** Where the check runs an API process of its own, the third copy, to kill it. */
const OWN_API = { index: 2, port: '3100', metricsPort: '9465', startTimeoutMs: 30_000 };
const TEST_NAME = 'idempotency-check';

interface Answer {
  /** 0 when no answer came at all. */
  status: number;
  body: unknown;
}

type Outcome = Pick<CheckResult, 'passed' | 'detail'>;

/** Buying with one key gives one order, however often and wherever the request is repeated. */
export async function runChecks(context: CheckContext): Promise<CheckReport> {
  await countUsers(context);
  const { hostname, port } = new URL(context.apiUrl);
  const addresses = await resolve4(hostname);
  const [first, second] = addresses.map((address) => `http://${address}:${port}`);
  if (!first || !second) throw new Error('This lesson needs two copies of the API. Run make up.');

  // Foreign keys are not enforced here, so the test rows can be deleted whatever refers to them.
  const cleaner = await new DataSource({
    ...context.dataSource.options,
    extra: { options: '-c session_replication_role=replica' },
  }).initialize();
  try {
    await removeTestData(cleaner, addresses);
    try {
      const shop = new TestShop(context.dataSource, [
        first,
        second,
        `http://127.0.0.1:${OWN_API.port}`,
      ]);
      const creation = () => checkOrderCreation({ ...context, dataSource: cleaner });
      return { results: await runSteps(shop, creation) };
    } finally {
      await removeTestData(cleaner, addresses);
    }
  } finally {
    await cleaner.destroy();
  }
}

async function runSteps(
  shop: TestShop,
  creation: () => Promise<CheckResult>,
): Promise<CheckResult[]> {
  const steps: [title: string, hint: string, run: () => Promise<Outcome>][] = [
    [
      'Creating an order works',
      'Writing is broken or the data does not match. Look at docker compose logs api and at your migrations.',
      creation,
    ],
    [
      'Without a key every request is a new order',
      'Old clients do not send the header, and for them nothing may change.',
      () => withoutKey(shop),
    ],
    [
      'A repeat after a lost answer returns the first order',
      'The client sent the same key twice. How can the server know that it has seen this key, and what did it answer then?',
      () => repeats(shop),
    ],
    [
      'A repeat that reaches the other copy of the API returns the first order',
      'The API runs in two copies. What do they share?',
      () => repeatsOnOtherCopy(shop),
    ],
    [
      'Parallel repeats create one order',
      'Several requests look at the same moment, and none of them sees the others yet. Who can decide which one is first?',
      () => parallelRepeats(shop),
    ],
    [
      'The same key with other content is refused with 422',
      'A known key does not prove that it is the same purchase. What else has to match, also when both requests arrive together?',
      () => otherContent(shop),
    ],
    [
      'A key belongs to one user and one purchase',
      'Two users may send the same key, and one user may buy the same thing again with a new key.',
      () => scopeOfKey(shop),
    ],
    [
      'Repeats for the last item in stock return the order',
      'The first attempt took the last item. In what order does the server ask its questions when the repeat arrives?',
      () => lastItem(shop),
    ],
    [
      'After the API process died midway a repeat creates the order',
      'The process was killed in the middle of the first attempt, so none of its code could run any more. What did the attempt leave in the database, and what does the repeat make of it?',
      () => killedAttempt(shop),
    ],
  ];

  const results: CheckResult[] = [];
  for (const [title, hint, run] of steps) {
    console.log(`Checking: ${title}...`);
    const outcome = shop.stuck
      ? { passed: false, detail: 'Not checked, because the API stopped answering before.' }
      : await run().catch((error: unknown) => ({
          passed: false,
          detail: error instanceof Error ? error.message : String(error),
        }));
    results.push({ title, hint, passed: outcome.passed, detail: outcome.detail });
  }
  console.log();
  return results;
}

async function withoutKey(shop: TestShop): Promise<Outcome> {
  const userId = await shop.addUser();
  const items = [{ productId: await shop.addProduct(), quantity: 1 }];
  const first = await shop.buy(0, userId, null, items);
  const second = await shop.buy(0, userId, null, items);
  const orders = await shop.countOrders(userId);
  return {
    passed: first.status === 201 && second.status === 201 && orders === 2,
    detail: `Two equal requests without a key: answers ${describe(first)} and ${describe(second)}, orders: ${orders}, expected 2.`,
  };
}

async function repeats(shop: TestShop): Promise<Outcome> {
  const userId = await shop.addUser();
  const productId = await shop.addProduct();
  const otherId = await shop.addProduct();
  const items = [
    { productId: otherId, quantity: 2 },
    { productId, quantity: 1 },
  ];
  let same = 0;
  for (let index = 0; index < PURCHASES; index += 1) {
    // One key has the maximum length that the contract allows.
    const key = index === 0 ? newKey().padEnd(255, '-') : newKey();
    const first = await shop.buyFirst(index % 2, userId, key, items);
    if (isSame(await shop.buy(index % 2, userId, key, items), first)) same += 1;
  }
  const orders = await shop.countOrders(userId);
  const sold = STOCK - (await shop.stockOf(productId));
  return {
    passed: same === PURCHASES && orders === PURCHASES && sold === PURCHASES,
    detail: `${PURCHASES} purchases, each sent twice: orders ${orders}, items taken from stock ${sold}, repeats with the first status and body ${same}.`,
  };
}

async function repeatsOnOtherCopy(shop: TestShop): Promise<Outcome> {
  const userId = await shop.addUser();
  const items = [{ productId: await shop.addProduct(), quantity: 1 }];
  let same = 0;
  for (const copy of [0, 1]) {
    const key = newKey();
    const first = await shop.buyFirst(copy, userId, key, items);
    if (isSame(await shop.buy(1 - copy, userId, key, items), first)) same += 1;
  }
  const orders = await shop.countOrders(userId);
  return {
    passed: same === 2 && orders === 2,
    detail: `2 purchases, first sent to one copy, then to the other: orders ${orders}, repeats with the first status and body ${same}.`,
  };
}

async function parallelRepeats(shop: TestShop): Promise<Outcome> {
  const userId = await shop.addUser();
  const productId = await shop.addProduct();
  const items = [{ productId, quantity: 1 }];
  const attempts = Array.from({ length: PARALLEL.keys }, () => ({
    key: newKey(),
    sent: [] as Promise<Answer>[],
  }));
  await shop.whileLocked([productId], async () => {
    for (let index = 0; index < PARALLEL.requests; index += 1) {
      for (const { key, sent } of attempts) sent.push(shop.buy(index % 2, userId, key, items));
    }
    await sleep(OVERLAP_MS);
  });

  const wrong: Answer[] = [];
  for (const { key, sent } of attempts) {
    const answers = await Promise.all(sent);
    const later = await shop.buyUntilKnown(0, userId, key, items);
    if (later.status !== 201) wrong.push(later);
    wrong.push(...answers.filter((answer) => !isSame(answer, later) && !isInProgress(answer)));
  }
  const orders = await shop.countOrders(userId);
  const sold = STOCK - (await shop.stockOf(productId));
  return {
    passed: wrong.length === 0 && orders === PARALLEL.keys && sold === PARALLEL.keys,
    detail: `${PARALLEL.keys} keys, each sent ${PARALLEL.requests} times at once to both copies: orders ${orders}, items taken from stock ${sold}, ${describeWrong(wrong)}.`,
  };
}

async function otherContent(shop: TestShop): Promise<Outcome> {
  const userId = await shop.addUser();
  const productIds = [await shop.addProduct(), await shop.addProduct()] as const;
  const [items, otherProduct] = productIds.map((productId) => [{ productId, quantity: 1 }]) as [
    CreateOrderItemDto[],
    CreateOrderItemDto[],
  ];

  const key = newKey();
  const first = await shop.buyFirst(0, userId, key, items);
  const otherQuantity = [{ productId: productIds[0], quantity: 2 }];
  const refusals = [
    await shop.buy(0, userId, key, otherQuantity),
    await shop.buy(1, userId, key, otherProduct),
  ];
  const wrong = refusals.filter(({ status }) => status !== 422);
  const repeat = await shop.buy(0, userId, key, items);
  if (!isSame(repeat, first)) wrong.push(repeat);

  // The same at once: one of the two contents wins the key, the other one is refused.
  const contested = Array.from({ length: 10 }, () => newKey());
  const sent: Promise<Answer>[] = [];
  await shop.whileLocked([...productIds], async () => {
    for (const contestedKey of contested) {
      sent.push(shop.buy(0, userId, contestedKey, items));
      sent.push(shop.buy(1, userId, contestedKey, otherProduct));
    }
    await sleep(OVERLAP_MS);
  });
  await Promise.all(sent);
  for (const contestedKey of contested) {
    const answers = [
      await shop.buyUntilKnown(0, userId, contestedKey, items),
      await shop.buyUntilKnown(1, userId, contestedKey, otherProduct),
    ];
    const statuses = answers.map(({ status }) => status).toSorted((a, b) => a - b);
    if (!isDeepStrictEqual(statuses, [201, 422])) wrong.push(...answers);
  }

  const orders = await shop.countOrders(userId);
  const expected = 1 + contested.length;
  return {
    passed: wrong.length === 0 && orders === expected,
    detail: `${expected} keys, each sent with different content: orders ${orders}, expected ${expected}, ${describeWrong(wrong)}.`,
  };
}

async function scopeOfKey(shop: TestShop): Promise<Outcome> {
  const users = [await shop.addUser(), await shop.addUser()] as const;
  const items = [{ productId: await shop.addProduct(), quantity: 1 }];
  const key = newKey();
  const answers = [
    await shop.buy(0, users[0], key, items),
    await shop.buy(0, users[1], key, items),
    await shop.buy(0, users[0], newKey(), items),
  ];
  const orders = [await shop.countOrders(users[0]), await shop.countOrders(users[1])];
  return {
    passed: answers.every(({ status }) => status === 201) && isDeepStrictEqual(orders, [2, 1]),
    detail: `The first user bought the same thing with two keys: orders ${orders[0]}, expected 2. The second user sent the first of these keys: orders ${orders[1]}, expected 1. Answers: ${answers.map(describe).join(', ')}.`,
  };
}

async function lastItem(shop: TestShop): Promise<Outcome> {
  const userId = await shop.addUser();
  const oneByOne = [{ productId: await shop.addProduct(1), quantity: 1 }];
  const atOnce = { productId: await shop.addProduct(1), quantity: 1 };

  const key = newKey();
  const first = await shop.buyFirst(0, userId, key, oneByOne);
  const repeated = [
    await shop.buy(0, userId, key, oneByOne),
    await shop.buy(1, userId, key, oneByOne),
  ];
  const wrong = repeated.filter((answer) => !isSame(answer, first));

  const parallelKey = newKey();
  const sent: Promise<Answer>[] = [];
  await shop.whileLocked([atOnce.productId], async () => {
    for (let index = 0; index < 10; index += 1) {
      sent.push(shop.buy(index % 2, userId, parallelKey, [atOnce]));
    }
    await sleep(OVERLAP_MS);
  });
  const answers = await Promise.all(sent);
  const later = await shop.buyUntilKnown(0, userId, parallelKey, [atOnce]);
  if (later.status !== 201) wrong.push(later);
  wrong.push(...answers.filter((answer) => !isSame(answer, later) && !isInProgress(answer)));

  const orders = await shop.countOrders(userId);
  return {
    passed: wrong.length === 0 && orders === 2,
    detail: `2 products with one item each, bought with repeats one by one and at once: orders ${orders}, expected 2, ${describeWrong(wrong)}.`,
  };
}

async function killedAttempt(shop: TestShop): Promise<Outcome> {
  const userId = await shop.addUser();
  const productId = await shop.addProduct();
  const items = [{ productId, quantity: 1 }];
  const key = newKey();

  await whileOwnApiRuns(async (kill) => {
    let sessions: number[] = [];
    await shop.whileLocked([productId], async (lockOwner) => {
      const attempt = shop.buy(OWN_API.index, userId, key, items);
      sessions = await shop.waitForBlockedBy(lockOwner);
      await kill();
      await attempt;
    });
    await shop.waitForEndOf(sessions);
  });
  const left = await shop.countOrders(userId);

  const startedAt = performance.now();
  const repeat = await shop.buyUntilKnown(0, userId, key, items);
  const seconds = ((performance.now() - startedAt) / 1000).toFixed(1);
  const orders = await shop.countOrders(userId);
  const sold = STOCK - (await shop.stockOf(productId));
  return {
    // An order of the first attempt is fine only if the repeat returns it.
    passed: repeat.status === 201 && orders === 1 && sold === 1,
    detail: `The killed attempt left ${left} orders. The repeat got ${describe(repeat)} after ${seconds} s, orders: ${orders}, expected 1, items taken from stock ${sold}.`,
  };
}

/** Runs one more API process inside this container. It is dead when the function returns. */
async function whileOwnApiRuns(
  action: (kill: () => Promise<void>) => Promise<void>,
): Promise<void> {
  const { port, metricsPort, startTimeoutMs } = OWN_API;
  const api = spawn(process.execPath, ['dist/main.js'], {
    env: { ...process.env, PORT: port, METRICS_PORT: metricsPort },
    stdio: 'ignore',
  });
  const exited = once(api, 'exit');
  const kill = async () => {
    api.kill('SIGKILL');
    await exited;
  };
  try {
    const deadline = performance.now() + startTimeoutMs;
    const isReady = () =>
      fetch(`http://127.0.0.1:${port}/api/health`).then(
        ({ ok }) => ok,
        () => false,
      );
    while (!(await isReady())) {
      if (api.exitCode !== null || performance.now() > deadline) {
        throw new Error('The check could not start an API process of its own.');
      }
      await sleep(100);
    }
    await action(kill);
  } finally {
    await kill();
  }
}

/** Test users and products of this check, and purchases sent to a chosen copy of the API. */
class TestShop {
  /** The API holds a request forever, so further steps would only wait. */
  stuck = false;

  constructor(
    private readonly dataSource: DataSource,
    private readonly copies: [string, string, string],
  ) {}

  async addUser(): Promise<number> {
    return this.insert('INSERT INTO users (email, name) VALUES ($1, $2) RETURNING id', [
      `${TEST_NAME}-${randomUUID()}`,
      TEST_NAME,
    ]);
  }

  async addProduct(stock = STOCK): Promise<number> {
    return this.insert(
      `INSERT INTO products (name, description, price_cents, stock)
       VALUES ($1, 'Exists only while make check runs', 1500, $2) RETURNING id`,
      [TEST_NAME, stock],
    );
  }

  private async insert(sql: string, parameters: unknown[]): Promise<number> {
    const [row] = await this.dataSource.query<[{ id: number }]>(sql, parameters);
    return row.id;
  }

  countOrders(userId: number): Promise<number> {
    return this.dataSource.manager.countBy(Order, { userId });
  }

  async stockOf(id: number): Promise<number> {
    return (await this.dataSource.manager.findOneByOrFail(Product, { id })).stock;
  }

  async buy(
    copy: number,
    userId: number,
    key: string | null,
    items: CreateOrderItemDto[],
  ): Promise<Answer> {
    if (this.stuck) return { status: 0, body: null };
    try {
      const response = await fetch(`${this.copies[copy]}/api/orders`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'X-User-Id': String(userId),
          ...(key !== null && { 'Idempotency-Key': key }),
        },
        body: JSON.stringify({ items }),
        signal: AbortSignal.timeout(ANSWER_TIMEOUT_MS),
      });
      const text = await response.text();
      return { status: response.status, body: text === '' ? null : JSON.parse(text) };
    } catch (error) {
      if (error instanceof Error && error.name === 'TimeoutError') this.stuck = true;
      return { status: 0, body: null };
    }
  }

  async buyFirst(...request: Parameters<TestShop['buy']>): Promise<Answer> {
    const answer = await this.buy(...request);
    if (answer.status !== 201) {
      throw new Error(`The first request with a new key got ${describe(answer)}, expected 201.`);
    }
    return answer;
  }

  /** What a client does: repeats the request while the outcome is unknown. */
  async buyUntilKnown(...request: Parameters<TestShop['buy']>): Promise<Answer> {
    const deadline = performance.now() + RECOVERY_MS;
    for (;;) {
      const answer = await this.buy(...request);
      const isUnknown = answer.status === 0 || answer.status >= 500 || isInProgress(answer);
      if (!isUnknown || this.stuck || performance.now() > deadline) return answer;
      await sleep(200);
    }
  }

  /** Keeps the product rows locked, so that no purchase of them can finish during the action. */
  async whileLocked(
    productIds: number[],
    action: (lockOwner: number) => Promise<void>,
  ): Promise<void> {
    await this.dataSource.transaction(async (manager) => {
      const [row] = await manager.query<[{ pid: number }]>('SELECT pg_backend_pid() AS pid');
      await manager.query('SELECT id FROM products WHERE id = ANY($1) ORDER BY id FOR UPDATE', [
        productIds,
      ]);
      await action(row.pid);
    });
  }

  /** Returns the database sessions of the request that waits for the given one. */
  async waitForBlockedBy(lockOwner: number): Promise<number[]> {
    const deadline = performance.now() + ANSWER_TIMEOUT_MS;
    while (performance.now() < deadline) {
      const blocked = await this.dataSource.query<{ pid: number }[]>(
        'SELECT pid FROM pg_stat_activity WHERE $1 = ANY(pg_blocking_pids(pid))',
        [lockOwner],
      );
      if (blocked.length > 0) return blocked.map(({ pid }) => pid);
      await sleep(50);
    }
    throw new Error('The purchase did not try to change the stock of its product.');
  }

  /** The session of a killed client lives until its statement gets the lock. */
  async waitForEndOf(sessions: number[]): Promise<void> {
    const deadline = performance.now() + ANSWER_TIMEOUT_MS;
    while (performance.now() < deadline) {
      const alive = await this.dataSource.query<unknown[]>(
        'SELECT 1 FROM pg_stat_activity WHERE pid = ANY($1)',
        [sessions],
      );
      if (alive.length === 0) return;
      await sleep(50);
    }
    throw new Error('The database session of the killed API process did not end.');
  }
}

const newKey = (): string => `${TEST_NAME}-${randomUUID()}`;

function errorCode({ body }: Answer): string | undefined {
  const { code } = (body ?? {}) as { code?: unknown };
  return typeof code === 'string' ? code : undefined;
}

const isSame = (answer: Answer, first: Answer): boolean =>
  answer.status === 201 && isDeepStrictEqual(answer, first);

function isInProgress(answer: Answer): boolean {
  const code = errorCode(answer);
  return answer.status === 409 && code !== undefined && code !== 'OUT_OF_STOCK';
}

function describe(answer: Answer): string {
  if (answer.status === 0) return 'no answer';
  if (answer.status < 400) return String(answer.status);
  return `${answer.status} ${errorCode(answer) ?? 'without a code'}`;
}

function describeWrong(answers: Answer[]): string {
  if (answers.length === 0) return 'no wrong answers';
  const names = answers.map((answer) =>
    answer.status === 201 ? '201 with another order' : describe(answer),
  );
  const kinds = [...new Set(names)].join(', ');
  return `wrong answers ${answers.length} (${kinds})`;
}

/** A foreign key as SQL: the two tables and the conditions on their columns. */
interface Reference {
  child: string;
  parent: string;
  match: string;
  present: string;
}

/**
 * Deletes the test users and products, then every row that refers to a deleted one, in any table.
 * Runs before the check too, in case an earlier run was killed.
 */
async function removeTestData(cleaner: DataSource, apiAddresses: string[]): Promise<void> {
  for (let attempt = 1; ; attempt += 1) {
    try {
      await cleaner.transaction(async (manager) => {
        await manager.query(`SET LOCAL lock_timeout = '2s'`);
        await manager.query(`DELETE FROM users WHERE email LIKE $1`, [`${TEST_NAME}-%`]);
        await manager.query(`DELETE FROM products WHERE name = $1`, [TEST_NAME]);

        const references = await manager.query<Reference[]>(`
          SELECT conrelid::regclass AS child, confrelid::regclass AS parent,
                 string_agg(format('child.%I = parent.%I', c.attname, p.attname), ' AND ') AS match,
                 string_agg(format('child.%I IS NOT NULL', c.attname), ' AND ') AS present
          FROM pg_constraint
          CROSS JOIN LATERAL unnest(conkey, confkey) AS k (child_column, parent_column)
          JOIN pg_attribute AS c ON c.attrelid = conrelid AND c.attnum = k.child_column
          JOIN pg_attribute AS p ON p.attrelid = confrelid AND p.attnum = k.parent_column
          WHERE contype = 'f'
          GROUP BY pg_constraint.oid
        `);
        let deleted: number;
        do {
          deleted = 0;
          for (const { child, parent, match, present } of references) {
            const [, count] = await manager.query<[unknown[], number]>(`
              DELETE FROM ${child} AS child
              WHERE ${present}
                AND NOT EXISTS (SELECT 1 FROM ${parent} AS parent WHERE ${match})
            `);
            deleted += count;
          }
        } while (deleted > 0);
      });
      return;
    } catch (error) {
      if (attempt === 5) throw error;
      // Requests that wait for each other inside the API would hold the test rows forever.
      await cleaner.query(
        `SELECT pg_terminate_backend(pid) FROM pg_stat_activity
         WHERE client_addr = ANY($1::inet[]) AND xact_start IS NOT NULL`,
        [apiAddresses],
      );
    }
  }
}
