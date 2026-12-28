import { spawn } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { resolve4 } from 'node:dns/promises';
import { once } from 'node:events';
import { type AddressInfo, connect, createServer, type Socket } from 'node:net';
import { setTimeout as sleep } from 'node:timers/promises';
import { isDeepStrictEqual } from 'node:util';
import { DataSource } from 'typeorm';
import { loadConfig } from '../config/config.js';
import type { CreateOrderItemDto } from '../orders/create-order.dto.js';
import { Order } from '../orders/order.entity.js';
import { Product } from '../products/product.entity.js';
import type { CheckReport, CheckResult } from './lib/report.js';
import { type CheckContext, checkOrderCreation, countUsers } from './lib/shop.js';

const PURCHASES = 50;
const PARALLEL = { keys: 5, requests: 20 };
const STOCK = 100_000;
/** After this time the API is considered stuck, not slow. Longer than the slow attempt below. */
const ANSWER_TIMEOUT_MS = 20_000;
/** The contract allows 10 s to recover from an attempt that broke midway. One more for the way. */
const RECOVERY_MS = 11_000;
/** Parallel requests are held this long at a locked product, so that they really overlap. */
const OVERLAP_MS = 500;
/**
 * The last repeat goes out after 12.25 s, later than any takeover that the recovery steps accept.
 * So whoever takes over a dead attempt also tries it with this slow one.
 */
const SLOW = { repeats: 8, intervalMs: 1_750 };
const SLOW_SECONDS = (SLOW.repeats * SLOW.intervalMs) / 1000;
/** The late repeat comes this long after the first answer: later than any accepted takeover. */
const LATE_REPEAT_MS = RECOVERY_MS + 1_500;
/** The API process that the check starts for itself, the third copy, to kill it. */
const OWN_API = { index: 2, port: '3100', metricsPort: '9465', startTimeoutMs: 30_000 };
const TEST_NAME = 'idempotency-check';

/** What a client sends, the same in every repeat. */
interface Purchase {
  userId: number;
  key: string | null;
  items: CreateOrderItemDto[];
}

interface Answer {
  /** 0 when no answer came at all. */
  status: number;
  body: unknown;
}

type Outcome = Pick<CheckResult, 'passed' | 'detail'>;

interface Step {
  title: string;
  hint: string;
  run: (shop: TestShop) => Promise<Outcome>;
}

/** Buying with one key gives one order, however often, when and wherever the request is repeated. */
export async function runChecks(context: CheckContext): Promise<CheckReport> {
  await countUsers(context);
  const { hostname, port } = new URL(context.apiUrl);
  const addresses = await resolve4(hostname);
  const [first, second] = addresses.map((address) => `http://${address}:${port}`);
  if (!first || !second) throw new Error('This lesson needs two copies of the API. Run make up.');

  const interruption = new Error('The check was interrupted.');
  const shop = new TestShop(context.dataSource, [
    first,
    second,
    `http://127.0.0.1:${OWN_API.port}`,
  ]);
  // Not `once`: docker compose sends the signal twice, and the second one must not stop the cleanup.
  process.on('SIGINT', () => {
    shop.stop.abort(interruption);
  });

  // Foreign keys are not enforced here, so the test rows can be deleted whatever refers to them.
  const cleaner = await new DataSource({
    ...context.dataSource.options,
    extra: { options: '-c session_replication_role=replica' },
  }).initialize();
  try {
    await removeTestData(cleaner, addresses);
    const results = await runSteps(shop, () =>
      checkOrderCreation({ ...context, dataSource: cleaner }),
    );
    if (shop.stop.signal.reason === interruption) throw interruption;
    return { results };
  } finally {
    await removeTestData(cleaner, addresses).finally(() => cleaner.destroy());
  }
}

async function runSteps(
  shop: TestShop,
  creation: () => Promise<CheckResult>,
): Promise<CheckResult[]> {
  let everyRequestIsNew = false;
  let early: FinishedPurchase | undefined;
  const steps: Step[] = [
    {
      title: 'Without a key every request is a new order',
      hint: 'Old clients do not send the header, and for them nothing may change.',
      run: async () => {
        const outcome = await withoutKey(shop);
        everyRequestIsNew = outcome.passed;
        return outcome;
      },
    },
    {
      title: 'Creating an order works',
      hint: 'Writing is broken or the data does not match. Look at docker compose logs api and at your migrations.',
      // It buys as a demo user and deletes the order it gets, which must not be an older one.
      run: async () =>
        everyRequestIsNew
          ? creation()
          : { passed: false, detail: 'Not checked, because the check above did not pass.' },
    },
    {
      title: 'A repeat after a lost answer returns the first order',
      hint: 'The client sent the same key twice. How can the server know that it has seen this key, and what did it answer then?',
      run: async () => {
        early = await finishPurchase(shop);
        return repeats(shop);
      },
    },
    {
      title: 'A repeat that reaches the other copy of the API returns the first order',
      hint: 'The API runs in two copies. What do they share?',
      run: repeatsOnOtherCopy,
    },
    {
      title: 'Parallel repeats create one order',
      hint: 'Several requests look at the same moment, and none of them sees the others yet. Who can decide which one is first?',
      run: parallelRepeats,
    },
    {
      title: 'The same key with other content is refused with 422',
      hint: 'A known key does not prove that it is the same purchase. What else has to match, in every line of the order? And when two different requests arrive together, what does the one that had to wait get?',
      run: otherContent,
    },
    {
      title: 'A key belongs to one user and one purchase',
      hint: 'Two users may send the same key, and one user may buy the same thing again with a new key.',
      run: scopeOfKey,
    },
    {
      title: 'Repeats for the last item in stock return the order',
      hint: 'The first attempt took the last item. In what order does the server ask its questions when the repeat arrives?',
      run: lastItem,
    },
    {
      title: 'A slow first attempt and its repeats create one order',
      hint: 'The first attempt was slow, not dead. If a repeat takes over the purchase, what stops the slow attempt from finishing it too?',
      run: slowAttempt,
    },
    {
      title: 'A repeat long after the purchase returns the first order',
      hint: 'The purchase was finished when the repeat came, only some time had passed. If a repeat may take over an attempt after some seconds, how does it know that there is still something to finish?',
      run: async () =>
        early
          ? lateRepeat(shop, early)
          : { passed: false, detail: 'Not checked, because the first purchase did not work.' },
    },
    {
      title: 'The first attempt fails with an unexpected error: a repeat creates the order',
      hint: 'The database cancelled a statement in the middle of the first attempt, as it does after a timeout. The API and its connection live on. What does the server remember about an attempt that failed like this, and does the repeat still get its chance?',
      run: failedStatement,
    },
    {
      title: 'The API process dies before the order is saved: a repeat creates the order',
      hint: 'The process was killed in the middle of the first attempt, so none of its code could run any more. What did the attempt leave in the database, and what does the repeat make of it?',
      run: killedBeforeCommit,
    },
    {
      title: 'The API process dies right after the order is saved: a repeat returns the order',
      hint: 'The order was in the database, but the process could not do anything after that. How can the repeat find out that this key already has an order?',
      run: killedAfterCommit,
    },
  ];

  const results: CheckResult[] = [];
  for (const { title, hint, run } of steps) {
    const duration = run === slowAttempt ? ` (takes ${SLOW_SECONDS} seconds)` : '';
    console.log(`Checking: ${title}${duration}...`);
    const { signal } = shop.stop;
    const outcome = signal.aborted
      ? { passed: false, detail: `Not checked. ${messageOf(signal.reason)}` }
      : await run(shop).catch((error: unknown) => ({ passed: false, detail: messageOf(error) }));
    results.push({ title, hint, passed: outcome.passed, detail: outcome.detail });
  }
  console.log();
  return results;
}

async function withoutKey(shop: TestShop): Promise<Outcome> {
  const purchase = { ...(await shop.newPurchase()), key: null };
  const answers = [await shop.buy(0, purchase), await shop.buy(0, purchase)];
  const wrong = await shop.findWithoutOrder(answers.map((answer) => ({ answer, purchase })));
  const orders = await shop.countOrders(purchase);
  return {
    passed: wrong.length === 0 && orders === 2,
    detail: `Two equal requests without a key: orders: ${orders}, expected 2, ${describeWrong(wrong)}.`,
  };
}

async function repeats(shop: TestShop): Promise<Outcome> {
  const purchase = await shop.newPurchase();
  purchase.items.push({ productId: await shop.addProduct(), quantity: 2 });
  let same = 0;
  for (let index = 0; index < PURCHASES; index += 1) {
    // One key has the maximum length that the contract allows.
    const key = index === 0 ? newKey().padEnd(255, '-') : newKey();
    const first = await shop.buyFirst(index % 2, { ...purchase, key });
    if (isSame(await shop.buy(index % 2, { ...purchase, key }), first)) same += 1;
  }
  const orders = await shop.countOrders(purchase);
  const sold = await shop.countSold(purchase);
  return {
    passed: same === PURCHASES && orders === PURCHASES && sold === PURCHASES,
    detail: `${PURCHASES} purchases, each sent twice: orders ${orders}, items taken from stock ${sold}, repeats with the first status and body ${same}.`,
  };
}

async function repeatsOnOtherCopy(shop: TestShop): Promise<Outcome> {
  const purchase = await shop.newPurchase();
  let same = 0;
  for (const copy of [0, 1]) {
    const key = newKey();
    const first = await shop.buyFirst(copy, { ...purchase, key });
    if (isSame(await shop.buy(1 - copy, { ...purchase, key }), first)) same += 1;
  }
  const orders = await shop.countOrders(purchase);
  return {
    passed: same === 2 && orders === 2,
    detail: `2 purchases, first sent to one copy, then to the other: orders ${orders}, repeats with the first status and body ${same}.`,
  };
}

async function parallelRepeats(shop: TestShop): Promise<Outcome> {
  const purchase = await shop.newPurchase();
  const keys = Array.from({ length: PARALLEL.keys }, newKey);
  const answers = await shop.buyAtOnce(
    Array.from({ length: PARALLEL.requests }, (_, index) =>
      keys.map((key) => ({ copy: index % 2, purchase: { ...purchase, key } })),
    ).flat(),
  );

  const wrong: Answer[] = [];
  for (const [index, key] of keys.entries()) {
    const own = answers.filter((_, position) => position % keys.length === index);
    wrong.push(...(await shop.findWrongAnswers(own, { ...purchase, key })));
  }
  const orders = await shop.countOrders(purchase);
  const sold = await shop.countSold(purchase);
  return {
    passed: wrong.length === 0 && orders === PARALLEL.keys && sold === PARALLEL.keys,
    detail: `${PARALLEL.keys} keys, each sent ${PARALLEL.requests} times at once to both copies: orders ${orders}, items taken from stock ${sold}, ${describeWrong(wrong)}.`,
  };
}

async function otherContent(shop: TestShop): Promise<Outcome> {
  const purchase = await shop.newPurchase();
  const [a, b, c] = [
    { productId: await shop.addProduct(), quantity: 1 },
    { productId: await shop.addProduct(), quantity: 2 },
    { productId: await shop.addProduct(), quantity: 1 },
  ];

  const original = { ...purchase, items: [a, b] };
  const first = await shop.buyFirst(0, original);
  const changed = {
    'first line changed': [{ ...a, quantity: 2 }, b],
    'last line changed': [a, { ...b, quantity: 1 }],
    'quantities exchanged': [
      { ...a, quantity: b.quantity },
      { ...b, quantity: a.quantity },
    ],
    'another product': [a, c],
    'line added': [a, b, c],
    'line removed': [a],
  };
  const accepted: string[] = [];
  for (const [index, [change, items]] of Object.entries(changed).entries()) {
    const answer = await shop.buy(index % 2, { ...original, items });
    if (answer.status !== 422) accepted.push(`${change}: ${describe(answer)}`);
  }
  const repeated = isSame(await shop.buy(1, original), first);

  // Two contents at once: one of them wins the key, the other one never gets the order of the first.
  const contested = Array.from({ length: 10 }, () => {
    const key = newKey();
    return [
      { copy: 0, purchase: { ...purchase, key, items: [a] } },
      { copy: 1, purchase: { ...purchase, key, items: [b] } },
    ];
  });
  const rivals = contested.flat();
  const answers = await shop.buyAtOnce(rivals);
  const claims = answers
    .map((answer, index) => ({ answer, purchase: rivals[index]!.purchase }))
    .filter(({ answer }) => answer.status !== 422 && !isInProgress(answer));
  let undecided = 0;
  for (const pair of contested) {
    const statuses: number[] = [];
    for (const { copy, purchase: rival } of pair) {
      const answer = await shop.buyUntilKnown(copy, rival);
      statuses.push(answer.status);
      if (answer.status === 201) claims.push({ answer, purchase: rival });
    }
    if (!isDeepStrictEqual(new Set(statuses), new Set([201, 422]))) undecided += 1;
  }

  const wrong = await shop.findWithoutOrder(claims);
  const orders = await shop.countOrders(purchase);
  const expected = 1 + contested.length;
  return {
    passed:
      accepted.length === 0 &&
      repeated &&
      wrong.length === 0 &&
      undecided === 0 &&
      orders === expected,
    detail: `An order of two lines, repeated with other content: ${accepted.join(', ') || 'always 422'}. The original request after that: ${repeated ? 'the first order' : 'another answer'}. ${contested.length} keys, each sent with two contents at once: ${describeWrong(wrong)}, in later repeats ${undecided} keys without one 201 and one 422. Orders ${orders}, expected ${expected}.`,
  };
}

async function scopeOfKey(shop: TestShop): Promise<Outcome> {
  const purchase = await shop.newPurchase();
  const ofOtherUser = { ...purchase, userId: await shop.addUser() };
  const wrong = await shop.findWithoutOrder([
    { answer: await shop.buy(0, purchase), purchase },
    { answer: await shop.buy(0, ofOtherUser), purchase: ofOtherUser },
    { answer: await shop.buy(0, { ...purchase, key: newKey() }), purchase },
  ]);
  const orders = [await shop.countOrders(purchase), await shop.countOrders(ofOtherUser)];
  return {
    passed: wrong.length === 0 && isDeepStrictEqual(orders, [2, 1]),
    detail: `The first user bought the same thing with two keys: orders ${orders[0]}, expected 2. The second user sent the first of these keys: orders ${orders[1]}, expected 1. All three requests: ${describeWrong(wrong)}.`,
  };
}

async function lastItem(shop: TestShop): Promise<Outcome> {
  const oneByOne = await shop.newPurchase(1);
  const first = await shop.buyFirst(0, oneByOne);
  const answers = [await shop.buy(0, oneByOne), await shop.buy(1, oneByOne)];
  const wrong = answers.filter((answer) => !isSame(answer, first));

  const atOnce = await shop.newPurchase(1);
  const parallel = await shop.buyAtOnce(
    Array.from({ length: 10 }, (_, index) => ({ copy: index % 2, purchase: atOnce })),
  );
  wrong.push(...(await shop.findWrongAnswers(parallel, atOnce)));

  const orders = (await shop.countOrders(oneByOne)) + (await shop.countOrders(atOnce));
  return {
    passed: wrong.length === 0 && orders === 2,
    detail: `2 products with one item each, bought with repeats one by one and at once: orders ${orders}, expected 2, ${describeWrong(wrong)}.`,
  };
}

async function slowAttempt(shop: TestShop): Promise<Outcome> {
  const purchase = await shop.newPurchase();
  const sent: Promise<Answer>[] = [];
  await shop.whileLocked(purchase, async (lockOwner) => {
    sent.push(shop.buy(0, purchase));
    await shop.waitForBlockedBy(lockOwner);
    for (let repeat = 0; repeat < SLOW.repeats; repeat += 1) {
      sent.push(shop.buy(1, purchase));
      await shop.pause(SLOW.intervalMs);
    }
  });
  const wrong = await shop.findWrongAnswers(await Promise.all(sent), purchase);
  const orders = await shop.countOrders(purchase);
  const sold = await shop.countSold(purchase);
  return {
    passed: wrong.length === 0 && orders === 1 && sold === 1,
    detail: `The first attempt took ${SLOW_SECONDS} s, meanwhile ${SLOW.repeats} repeats went to the other copy: orders ${orders}, expected 1, items taken from stock ${sold}, ${describeWrong(wrong)}.`,
  };
}

interface FinishedPurchase {
  purchase: Purchase;
  answer: Answer;
  finishedAt: number;
}

async function finishPurchase(shop: TestShop): Promise<FinishedPurchase> {
  const purchase = await shop.newPurchase();
  const answer = await shop.buyFirst(0, purchase);
  return { purchase, answer, finishedAt: performance.now() };
}

async function lateRepeat(
  shop: TestShop,
  { purchase, answer, finishedAt }: FinishedPurchase,
): Promise<Outcome> {
  // The slow attempt has normally taken longer than this, so there is nothing left to wait for.
  await shop.pause(Math.max(0, finishedAt + LATE_REPEAT_MS - performance.now()));
  const seconds = ((performance.now() - finishedAt) / 1000).toFixed(1);
  const late = [await shop.buy(0, purchase), await shop.buy(1, purchase)];
  const wrong = late.filter((repeat) => !isSame(repeat, answer));
  const orders = await shop.countOrders(purchase);
  const sold = await shop.countSold(purchase);
  return {
    passed: wrong.length === 0 && orders === 1 && sold === 1,
    detail: `A purchase from the beginning of the check, repeated ${seconds} s later to both copies: orders ${orders}, expected 1, items taken from stock ${sold}, ${describeWrong(wrong)}.`,
  };
}

async function failedStatement(shop: TestShop): Promise<Outcome> {
  const purchase = await shop.newPurchase();
  let attempt: Promise<Answer> | undefined;
  await shop.whileLocked(purchase, async (lockOwner) => {
    attempt = shop.buy(0, purchase);
    await shop.cancelStatements(await shop.waitForBlockedBy(lockOwner));
  });
  const first = await attempt!;
  // The same copy: it is alive, so it must also get over the error itself.
  const { repeat, passed, detail } = await repeatOfBroken(shop, purchase);
  return {
    // The API may also try again by itself. Then the first attempt already returns the order.
    passed: passed && (isOutcomeUnknown(first) || isSame(first, repeat)),
    detail: `A statement of the first attempt was cancelled, and the client got ${describe(first)}. ${detail}`,
  };
}

async function killedBeforeCommit(shop: TestShop): Promise<Outcome> {
  const purchase = await shop.newPurchase();
  await whileOwnApiRuns(shop, purchase, async ({ kill }) => {
    let sessions: number[] = [];
    await shop.whileLocked(purchase, async (lockOwner) => {
      const attempt = shop.buy(OWN_API.index, purchase);
      sessions = await shop.waitForBlockedBy(lockOwner);
      await kill();
      await attempt;
    });
    await shop.waitForEndOf(sessions);
  });
  return repeatOfBroken(shop, purchase);
}

async function killedAfterCommit(shop: TestShop): Promise<Outcome> {
  const purchase = await shop.newPurchase();
  await whileOwnApiRuns(shop, purchase, async ({ kill, orderCommitted }) => {
    const attempt = shop.buy(OWN_API.index, purchase);
    const answer = await Promise.race([orderCommitted, attempt]);
    if (answer) throw new Error(`The first attempt got ${describe(answer)} and saved no order.`);
    await kill();
    await attempt;
  });
  return repeatOfBroken(shop, purchase);
}

async function repeatOfBroken(
  shop: TestShop,
  purchase: Purchase,
): Promise<Outcome & { repeat: Answer }> {
  const left = await shop.countOrders(purchase);
  const startedAt = performance.now();
  const repeat = await shop.buyUntilKnown(0, purchase);
  const seconds = ((performance.now() - startedAt) / 1000).toFixed(1);
  const orders = await shop.countOrders(purchase);
  const sold = await shop.countSold(purchase);
  const wrong = await shop.findWithoutOrder([{ answer: repeat, purchase }]);
  return {
    repeat,
    passed: wrong.length === 0 && orders === 1 && sold === 1,
    detail: `Orders left by the first attempt: ${left}. The repeat got ${wrong.length > 0 ? describeWrongAnswer(repeat) : 'the order'} after ${seconds} s, orders: ${orders}, expected 1, items taken from stock ${sold}.`,
  };
}

interface OwnApi {
  kill: () => Promise<void>;
  /** The order of the watched purchase is saved, and the process cannot know it. */
  orderCommitted: Promise<null>;
}

/** Runs one more API process inside this container. It is dead when the function returns. */
async function whileOwnApiRuns(
  shop: TestShop,
  purchase: Purchase,
  action: (api: OwnApi) => Promise<void>,
): Promise<void> {
  const { port, metricsPort, startTimeoutMs } = OWN_API;
  const database = await startDatabaseProxy(async () => (await shop.countOrders(purchase)) > 0);
  const api = spawn(process.execPath, ['dist/main.js'], {
    env: {
      ...process.env,
      PORT: port,
      METRICS_PORT: metricsPort,
      DB_HOST: '127.0.0.1',
      DB_PORT: String(database.port),
    },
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
      await shop.pause(100);
    }
    await action({ kill, orderCommitted: database.orderCommitted });
  } finally {
    await kill();
    database.close();
  }
}

/**
 * Stands between an API process and PostgreSQL. Before it passes on an answer, it looks whether the
 * order is already committed. From that moment on it passes nothing, so the process stays exactly
 * where it was when the order was saved: it cannot learn about it and cannot do the next step.
 */
async function startDatabaseProxy(isOrderCommitted: () => Promise<boolean>) {
  const { DB_HOST, DB_PORT } = loadConfig();
  let shut = false;
  let reportCommit: (nothing: null) => void;
  const orderCommitted = new Promise<null>((resolve) => {
    reportCommit = resolve;
  });

  const passAnswers = async (database: Socket, api: Socket) => {
    // One by one: the next answer waits until the check of the previous one is done.
    for await (const answer of database.iterator({ destroyOnReturn: false })) {
      if (!shut && (await isOrderCommitted())) {
        shut = true;
        reportCommit(null);
      }
      if (shut) return;
      api.write(answer as Buffer);
    }
    api.end();
  };
  const server = createServer((api) => {
    const database = connect(DB_PORT, DB_HOST);
    api.on('data', (request) => {
      if (!shut) database.write(request);
    });
    // A killed process closes its sockets, and this ends its database sessions.
    api.on('close', () => database.destroy());
    api.on('error', () => database.destroy());
    database.on('error', () => api.destroy());
    passAnswers(database, api).catch(() => api.destroy());
  });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  return {
    port: (server.address() as AddressInfo).port,
    orderCommitted,
    close: () => server.close(),
  };
}

/** Test users and products of this check, and purchases sent to a chosen copy of the API. */
class TestShop {
  /** Aborted when the API holds a request forever and on Ctrl+C: nothing waits any longer then. */
  readonly stop = new AbortController();

  constructor(
    private readonly dataSource: DataSource,
    private readonly copies: [string, string, string],
  ) {}

  /** A new user, a new product and a new key. */
  async newPurchase(stock = STOCK): Promise<Purchase & { key: string }> {
    const items = [{ productId: await this.addProduct(stock), quantity: 1 }];
    return { userId: await this.addUser(), key: newKey(), items };
  }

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
    this.stop.signal.throwIfAborted();
    const [row] = await this.dataSource.query<[{ id: number }]>(sql, parameters);
    return row.id;
  }

  countOrders({ userId }: Purchase): Promise<number> {
    return this.dataSource.manager.countBy(Order, { userId });
  }

  /** How many items of the first product were taken from the stock. */
  async countSold({ items }: Purchase): Promise<number> {
    const id = items[0]?.productId;
    return STOCK - (await this.dataSource.manager.findOneByOrFail(Product, { id })).stock;
  }

  async pause(ms: number): Promise<void> {
    await sleep(ms, undefined, { signal: this.stop.signal }).catch(() => undefined);
    this.stop.signal.throwIfAborted();
  }

  /** Never fails, so that it can run while the check does something else. */
  async buy(copy: number, { userId, key, items }: Purchase): Promise<Answer> {
    const timeout = AbortSignal.timeout(ANSWER_TIMEOUT_MS);
    try {
      const response = await fetch(`${this.copies[copy]}/api/orders`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'X-User-Id': String(userId),
          ...(key !== null && { 'Idempotency-Key': key }),
        },
        body: JSON.stringify({ items }),
        signal: AbortSignal.any([timeout, this.stop.signal]),
      });
      const text = await response.text();
      return { status: response.status, body: text === '' ? null : JSON.parse(text) };
    } catch {
      if (timeout.aborted) {
        this.stop.abort(
          new Error(`The API did not answer a purchase for ${ANSWER_TIMEOUT_MS / 1000} s.`),
        );
      }
      return { status: 0, body: null };
    }
  }

  async buyFirst(copy: number, purchase: Purchase): Promise<Answer> {
    const answer = await this.buy(copy, purchase);
    if ((await this.findWithoutOrder([{ answer, purchase }])).length > 0) {
      throw new Error(
        `The first request with a new key got ${describeWrongAnswer(answer)}, expected 201 with the new order.`,
      );
    }
    return answer;
  }

  /** What a client does: repeats the request while the outcome is unknown. */
  async buyUntilKnown(copy: number, purchase: Purchase): Promise<Answer> {
    const deadline = performance.now() + RECOVERY_MS;
    for (;;) {
      const answer = await this.buy(copy, purchase);
      if (!isOutcomeUnknown(answer) || performance.now() > deadline) return answer;
      await this.pause(200);
    }
  }

  /** Sends the requests together. None can finish before all of them are on their way. */
  async buyAtOnce(requests: { copy: number; purchase: Purchase }[]): Promise<Answer[]> {
    const items = requests.flatMap(({ purchase }) => purchase.items);
    let sent: Promise<Answer>[] = [];
    await this.whileLocked({ items }, async () => {
      sent = requests.map(({ copy, purchase }) => this.buy(copy, purchase));
      await this.pause(OVERLAP_MS);
    });
    return Promise.all(sent);
  }

  /** Repeats the purchase once more and compares: each answer is the order or "in progress". */
  async findWrongAnswers(answers: Answer[], purchase: Purchase): Promise<Answer[]> {
    const later = await this.buyUntilKnown(0, purchase);
    const wrong = answers.filter((answer) => !isSame(answer, later) && !isInProgress(answer));
    return [...(await this.findWithoutOrder([{ answer: later, purchase }])), ...wrong];
  }

  /** Every 201 must show a saved order of this user with the items that this request asked for. */
  async findWithoutOrder(sent: { answer: Answer; purchase: Purchase }[]): Promise<Answer[]> {
    const wrong: Answer[] = [];
    for (const { answer, purchase } of sent) {
      const { id, items } = (answer.body ?? {}) as { id?: number; items?: CreateOrderItemDto[] };
      const isRight =
        answer.status === 201 &&
        id !== undefined &&
        isDeepStrictEqual(quantitiesOf(items ?? []), quantitiesOf(purchase.items)) &&
        (await this.dataSource.manager.existsBy(Order, { id, userId: purchase.userId }));
      if (!isRight) wrong.push(answer);
    }
    return wrong;
  }

  /** Keeps the product rows locked, so that no purchase of them can finish during the action. */
  async whileLocked(
    { items }: Pick<Purchase, 'items'>,
    action: (lockOwner: number) => Promise<void>,
  ): Promise<void> {
    await this.dataSource.transaction(async (manager) => {
      const [row] = await manager.query<[{ pid: number }]>('SELECT pg_backend_pid() AS pid');
      await manager.query('SELECT id FROM products WHERE id = ANY($1) ORDER BY id FOR UPDATE', [
        items.map(({ productId }) => productId),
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
      await this.pause(50);
    }
    throw new Error('The purchase did not try to change the stock of its product.');
  }

  /** The statements fail, but the sessions and their transactions stay usable for the API. */
  async cancelStatements(sessions: number[]): Promise<void> {
    await this.dataSource.query('SELECT pg_cancel_backend(pid) FROM unnest($1::int[]) AS pid', [
      sessions,
    ]);
    // PostgreSQL only sends a signal. It has to arrive before the statement gets its lock.
    await this.pause(100);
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
      await this.pause(50);
    }
    throw new Error('The database session of the killed API process did not end.');
  }
}

const newKey = (): string => `${TEST_NAME}-${randomUUID()}`;

const messageOf = (error: unknown): string =>
  error instanceof Error ? error.message : String(error);

function errorCode({ body }: Answer): string | undefined {
  const { code } = (body ?? {}) as { code?: unknown };
  return typeof code === 'string' ? code : undefined;
}

/** By product, because the lines of an order may come back in any order. */
const quantitiesOf = (items: CreateOrderItemDto[]): Map<number, number> =>
  new Map(items.map(({ productId, quantity }) => [productId, quantity]));

const isSame = (answer: Answer, first: Answer): boolean =>
  answer.status === 201 && isDeepStrictEqual(answer, first);

function isInProgress(answer: Answer): boolean {
  const code = errorCode(answer);
  return answer.status === 409 && code !== undefined && code !== 'OUT_OF_STOCK';
}

const isOutcomeUnknown = (answer: Answer): boolean =>
  answer.status === 0 || answer.status >= 500 || isInProgress(answer);

function describe(answer: Answer): string {
  if (answer.status === 0) return 'no answer';
  if (answer.status < 400) return String(answer.status);
  return `${answer.status} ${errorCode(answer) ?? 'without a code'}`;
}

const describeWrongAnswer = (answer: Answer): string =>
  answer.status === 201 ? '201 without the right order' : describe(answer);

function describeWrong(answers: Answer[]): string {
  if (answers.length === 0) return 'no wrong answers';
  const kinds = [...new Set(answers.map(describeWrongAnswer))].join(', ');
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
