import { Worker } from 'node:worker_threads';
import type { DataSource } from 'typeorm';
import type { CreateOrderItemDto } from '../orders/create-order.dto.js';
import { Product } from '../products/product.entity.js';
import type { CheckReport, CheckResult } from './lib/report.js';
import { type CheckContext, checkOrderCreation, countUsers } from './lib/shop.js';

const REQUEST_TIMEOUT_MS = 30_000;
const SECOND_COPY = { port: 3000, startTimeoutMs: 30_000 };
const CLEANUP_LOCK_TIMEOUT_MS = 10_000;

const CLEANUP_FAILED = 'The products and buyers of the check could not be deleted.';
const CLEANUP_HINT =
  'Probably a transaction of the API is still open and holds them. Run docker compose restart api, then the next make check deletes them.';

// Rows of the check are found by these marks, also after an interrupted run.
const PRODUCT_PREFIX = 'make check: ';
const BUYER_DOMAIN = '@make-check.invalid';

interface Scenario {
  title: string;
  /**
   * The sale is repeated in rounds, one after another, each time with new products. A round lists
   * the stock of its products in the order of their ids.
   */
  rounds: number[][];
  orders: number;
  /** How many requests are in flight. */
  parallel: number;
  /**
   * What a buyer orders in a round with this stock. `product` is an index in the round, the order
   * is that of the request.
   */
  basket: (buyer: number, stock: number[]) => { product: number; quantity: number }[];
  /** How many orders have to be accepted. */
  expected: number;
}

const repeat = (times: number, rounds: number[][]) =>
  Array.from({ length: times }, () => rounds).flat();

const SCENARIOS: Scenario[] = [
  {
    title: 'Last items: 500 parallel orders for 100 pieces',
    rounds: [[100]],
    orders: 500,
    parallel: 500,
    basket: () => [{ product: 0, quantity: 1 }],
    expected: 100,
  },
  {
    title: 'Enough for everyone: 200 parallel orders of 2 pieces, 400 in stock',
    rounds: [[400]],
    orders: 200,
    parallel: 200,
    basket: () => [{ product: 0, quantity: 2 }],
    expected: 200,
  },
  {
    title: 'Mixed orders: 640 orders for one or two products, 20 at a time',
    // 40 orders in a round, and all of them need the product with the smaller stock. It has the
    // higher id in one half of the rounds and the lower id in the other.
    rounds: [
      // Too little for everyone. The moment when a product runs out is short, so one round could
      // miss a mistake in it.
      ...repeat(5, [
        [50, 30],
        [30, 50],
      ]),
      // Just enough: a buyer refused by mistake is not replaced by a later one.
      ...repeat(3, [
        [50, 40],
        [40, 50],
      ]),
    ],
    orders: 640,
    // As many as two copies of the API can write at once. A longer queue would only add waiting
    // time when the transactions get in each other's way.
    parallel: 20,
    // Half of the orders are for the scarce product alone. They are fewer than its stock, so some
    // orders for both products have to succeed.
    basket: (buyer, stock) => {
      const scarce = { product: stock.indexOf(Math.min(...stock)), quantity: 1 };
      const other = { product: 1 - scarce.product, quantity: 1 };
      // Pairs, because every second order goes to the other copy of the API.
      const pair = Math.floor(buyer / 2) % 4;
      if (pair % 2 === 0) return [scarce];
      return pair === 1 ? [scarce, other] : [other, scarce];
    },
    expected: 10 * 30 + 6 * 40,
  },
];

type Answer = { status: number; code?: string } | null;

interface Answers {
  accepted: number;
  refused: number;
  serverErrors: number;
  unanswered: number;
  /** Any other status, for example a 409 without the code OUT_OF_STOCK. */
  unexpected: string[];
}

interface ProductSale {
  before: number;
  after: number;
  ordered: number;
}

interface Sale {
  answers: Answers;
  /** In the order of their ids, round after round. */
  products: ProductSale[];
  savedOrders: number;
}

interface Problem {
  text: string;
  hint: string;
}

export async function runChecks(context: CheckContext): Promise<CheckReport> {
  const { dataSource, apiUrl } = context;
  await countUsers(context);
  await removeOwnRows(dataSource).catch((error: unknown) => {
    throw new Error(`${CLEANUP_FAILED} ${CLEANUP_HINT}`, { cause: error });
  });

  console.log('Starting a second copy of the API: in production there is rarely only one...');
  const secondCopy = await startSecondCopy();
  const apiUrls = [apiUrl, `http://127.0.0.1:${SECOND_COPY.port}`];

  const results: CheckResult[] = [];
  let unanswered = 0;
  let cleaned: boolean;
  try {
    for (const scenario of SCENARIOS) {
      console.log(`${scenario.title}...`);
      const sale = await runSale(dataSource, apiUrls, scenario);
      results.push(judge(scenario, sale));
      unanswered += sale.answers.unanswered;
    }
  } finally {
    await secondCopy.terminate();
    cleaned = await removeOwnRows(dataSource).then(
      () => true,
      () => false,
    );
  }
  if (!cleaned) {
    results.push({
      title: 'The check removed its data',
      passed: false,
      detail: CLEANUP_FAILED,
      hint: CLEANUP_HINT,
    });
  }

  console.log('Checking that an order can be created...\n');
  results.push(
    unanswered === 0
      ? await checkOrderCreation(context)
      : {
          title: 'Creating an order works',
          passed: false,
          detail: 'Not checked, because the API left requests without an answer.',
          hint: 'Solve that first, then run make up and make check again.',
        },
  );
  return { results };
}

/** The same program as in the api container, in a thread that can be stopped at any moment. */
async function startSecondCopy(): Promise<Worker> {
  const worker = new Worker(new URL('../main.js', import.meta.url), {
    env: { ...process.env, PORT: String(SECOND_COPY.port), LOG_LEVEL: 'silent' },
  });
  let failure: unknown;
  worker.once('error', (error: unknown) => {
    failure = error;
  });

  const deadline = performance.now() + SECOND_COPY.startTimeoutMs;
  while (performance.now() < deadline && failure === undefined) {
    const health = await fetch(`http://127.0.0.1:${SECOND_COPY.port}/api/health`, {
      signal: AbortSignal.timeout(1000),
    }).catch(() => null);
    if (health?.ok) return worker;
    await new Promise((resolve) => setTimeout(resolve, 100));
  }
  await worker.terminate();
  const reason = failure instanceof Error ? failure.message : 'no answer';
  throw new Error(`The second copy of the API did not start: ${reason}. Run make check again.`);
}

async function runSale(
  dataSource: DataSource,
  apiUrls: string[],
  { rounds, orders, parallel, basket }: Scenario,
): Promise<Sale> {
  const stock = rounds.flat();
  const productsPerRound = stock.length / rounds.length;
  const productIds = await createProducts(dataSource, stock);
  const buyerIds = await createBuyers(dataSource, orders);

  const responses: Answer[] = [];
  let next = 0;
  let broken = false;
  const worker = async (): Promise<void> => {
    // After an error the verdict is clear, so the remaining orders are not sent.
    while (next < orders && !broken) {
      const index = next++;
      const round = Math.floor((index * rounds.length) / orders);
      const items = basket(index, rounds[round] ?? []).map(({ product, quantity }) => ({
        productId: productIds[round * productsPerRound + product] ?? 0,
        quantity,
      }));
      const apiUrl = apiUrls[index % apiUrls.length] ?? '';
      const response = await placeOrder(apiUrl, buyerIds[index] ?? 0, items);
      responses.push(response);
      broken ||= response === null || response.status >= 500;
    }
  };
  await Promise.all(Array.from({ length: parallel }, worker));

  const [saved] = await dataSource.query<{ count: number }[]>(
    'SELECT count(*) FROM orders WHERE user_id = ANY ($1)',
    [buyerIds],
  );
  const rows = await dataSource.query<{ stock: number; ordered: number }[]>(
    `SELECT p.stock,
            (SELECT coalesce(sum(i.quantity), 0) FROM order_items AS i WHERE i.product_id = p.id) AS ordered
     FROM products AS p
     WHERE p.id = ANY ($1)
     ORDER BY p.id`,
    [productIds],
  );
  return {
    answers: countAnswers(responses),
    products: rows.map((row, index) => ({
      before: stock[index] ?? 0,
      after: row.stock,
      ordered: row.ordered,
    })),
    savedOrders: saved?.count ?? 0,
  };
}

async function createProducts(dataSource: DataSource, stock: number[]): Promise<number[]> {
  const products = stock.map((pieces, index) => ({
    name: `${PRODUCT_PREFIX}product ${index + 1}`,
    description: 'Created by make check, which also deletes it.',
    priceCents: 1000,
    stock: pieces,
  }));
  const { identifiers } = await dataSource.manager.insert(Product, products);
  return identifiers.map(({ id }) => id as number);
}

async function createBuyers(dataSource: DataSource, count: number): Promise<number[]> {
  const rows = await dataSource.query<{ id: number }[]>(
    `INSERT INTO users (email, name)
     SELECT gen_random_uuid() || $2, 'Check buyer' FROM generate_series(1, $1::integer) AS n
     RETURNING id`,
    [count, BUYER_DOMAIN],
  );
  return rows.map(({ id }) => id);
}

/** Null when there is no answer: a timeout or a broken connection. */
async function placeOrder(
  apiUrl: string,
  buyerId: number,
  items: CreateOrderItemDto[],
): Promise<Answer> {
  try {
    const response = await fetch(`${apiUrl}/api/orders`, {
      method: 'POST',
      headers: { 'X-User-Id': String(buyerId), 'Content-Type': 'application/json' },
      body: JSON.stringify({ items }),
      signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
    });
    const body = await response.text();
    return {
      status: response.status,
      code: response.status === 409 ? conflictCode(body) : undefined,
    };
  } catch {
    return null;
  }
}

function conflictCode(body: string): string | undefined {
  try {
    return (JSON.parse(body) as { code?: string } | null)?.code;
  } catch {
    return undefined;
  }
}

function countAnswers(responses: Answer[]): Answers {
  const answers: Answers = {
    accepted: 0,
    refused: 0,
    serverErrors: 0,
    unanswered: 0,
    unexpected: [],
  };
  for (const response of responses) {
    if (!response) answers.unanswered += 1;
    else if (response.status === 201) answers.accepted += 1;
    else if (response.status === 409 && response.code === 'OUT_OF_STOCK') answers.refused += 1;
    else if (response.status >= 500) answers.serverErrors += 1;
    else answers.unexpected.push(`${response.status} ${response.code ?? 'without a code'}`);
  }
  return answers;
}

function judge(scenario: Scenario, sale: Sale): CheckResult {
  const { accepted, refused, serverErrors, unanswered, unexpected } = sale.answers;
  const problems = findProblems(scenario, sale);
  const sent = accepted + refused + serverErrors + unanswered + unexpected.length;
  const counts = [
    `orders sent: ${sent}`,
    `accepted: ${accepted}`,
    `refused: ${refused}`,
    `errors 5xx: ${serverErrors}`,
    `other: ${unanswered + unexpected.length}`,
    ...describeStock(scenario, sale.products),
  ];
  return {
    title: scenario.title,
    passed: problems.length === 0,
    detail: [`${counts.join('; ')}.`, ...problems.map(({ text }) => text)].join('\n   '),
    hint: problems.map(({ hint }) => hint).join('\n   Hint: '),
  };
}

/** Totals over all rounds. With two products they are split into the scarce and the other one. */
function describeStock({ rounds }: Scenario, products: ProductSale[]): string[] {
  const describe = (group: ProductSale[]) => {
    const total = (key: keyof ProductSale) => group.reduce((sum, sale) => sum + sale[key], 0);
    return `stock ${total('before')} → ${total('after')}, pieces in orders: ${total('ordered')}`;
  };
  if (products.length === rounds.length) return [describe(products)];

  const scarcest = rounds.map((stock) => Math.min(...stock));
  const isScarce = ({ before }: ProductSale, index: number) =>
    before === scarcest[Math.floor((index * rounds.length) / products.length)];
  return [
    `scarce products: ${describe(products.filter(isScarce))}`,
    `the others: ${describe(products.filter((sale, index) => !isScarce(sale, index)))}`,
  ];
}

function findProblems({ rounds, orders, expected }: Scenario, sale: Sale): Problem[] {
  const { answers, products, savedOrders } = sale;
  const problems: Problem[] = [];
  const severalProducts = products.length > rounds.length;
  const alsoOverlap = severalProducts
    ? ' Do the same for two orders that have only one product in common.'
    : '';

  if (answers.serverErrors > 0) {
    problems.push({
      text: `Server errors: ${answers.serverErrors}. A buyer has to get either an order or a clear refusal.`,
      hint: 'Find the error in docker compose logs api. What did the database refuse to do, and what should the API do with such an answer?',
    });
  }
  if (answers.unanswered > 0) {
    problems.push({
      text: `Requests without an answer: ${answers.unanswered}. The connection broke or ${REQUEST_TIMEOUT_MS / 1000} s passed.`,
      hint: 'What does a request wait for, and what does it hold while it waits? Think of rows and of connections in the pool.',
    });
  }
  if (answers.unexpected.length > 0) {
    problems.push({
      text: `Unexpected answers: ${answers.unexpected.length}, for example ${answers.unexpected[0]}.`,
      hint: 'The API contract has not changed: 201 for an order, 409 with the code OUT_OF_STOCK when there is not enough stock.',
    });
  }

  const oversold = products.reduce(
    (sum, { before, ordered }) => sum + Math.max(0, ordered - before),
    0,
  );
  if (oversold > 0) {
    problems.push({
      text: `Oversold: ${oversold} pieces that the shop never had.`,
      hint: `Follow two orders that arrive at the same moment, step by step. What does each of them know about the stock when it decides?${alsoOverlap}`,
    });
  }

  if (answers.refused > orders - expected) {
    problems.push({
      text: `Wrongly refused: ${answers.refused - (orders - expected)} buyers, although there was enough stock for them.`,
      hint: 'Which situations end in OUT_OF_STOCK in your code? Only a real shortage should. What should happen to an order that ran into another one while there is still stock?',
    });
  }

  const mismatch = products.some(({ before, after, ordered }) => before - after !== ordered);
  if (mismatch && oversold === 0) {
    problems.push({
      text: 'The stock went down by a different number of pieces than the orders contain.',
      hint: `What happens to a change of the stock if another order writes at the same moment, or if its own order fails halfway? Follow the steps.${alsoOverlap}`,
    });
  }
  const incomplete = answers.accepted > expected && oversold === 0;
  if ((savedOrders !== answers.accepted || incomplete) && answers.unanswered === 0) {
    problems.push({
      text: `Orders accepted by the API: ${answers.accepted}, saved in the database: ${savedOrders}, possible with this stock: ${expected}.`,
      hint: 'A refused order must leave nothing behind, and an accepted one must be saved in full.',
    });
  }
  return problems;
}

/**
 * Deletes everything that belongs to the products and buyers of the check. The locks wait for
 * orders that are still being written, and a later one fails on the missing product or buyer.
 */
async function removeOwnRows(dataSource: DataSource): Promise<void> {
  await dataSource.transaction(async (manager) => {
    await manager.query(`SET LOCAL lock_timeout = ${CLEANUP_LOCK_TIMEOUT_MS}`);
    const products = await manager.query<{ id: number }[]>(
      'SELECT id FROM products WHERE starts_with(name, $1) ORDER BY id FOR UPDATE',
      [PRODUCT_PREFIX],
    );
    const buyers = await manager.query<{ id: number }[]>(
      `SELECT id FROM users WHERE email LIKE '%' || $1 ORDER BY id FOR UPDATE`,
      [BUYER_DOMAIN],
    );
    const productIds = products.map(({ id }) => id);
    const buyerIds = buyers.map(({ id }) => id);
    await manager.query(
      `DELETE FROM order_items
       WHERE product_id = ANY ($1) OR order_id IN (SELECT id FROM orders WHERE user_id = ANY ($2))`,
      [productIds, buyerIds],
    );
    await manager.query('DELETE FROM orders WHERE user_id = ANY ($1)', [buyerIds]);
    await manager.query('DELETE FROM products WHERE id = ANY ($1)', [productIds]);
    await manager.query('DELETE FROM users WHERE id = ANY ($1)', [buyerIds]);
  });
}
