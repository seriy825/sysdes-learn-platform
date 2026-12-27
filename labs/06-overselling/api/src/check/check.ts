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

/** One line of an order. `product` is an index in the stock of the round. */
interface Line {
  product: number;
  quantity: number;
}

interface Round {
  /** Shown with the counts when a scenario has different rounds. */
  label?: string;
  /** Pieces of every product before the sale, in the order of the product ids. */
  stock: number[];
  /** The lines of every order, as they stand in the request. */
  orders: Line[][];
}

interface Scenario {
  title: string;
  /** How many requests are in flight. */
  parallel: number;
  /** Sold one after another, each round with new products. */
  rounds: Round[];
}

const SCENARIOS: Scenario[] = [
  {
    title: 'Last items: 500 parallel orders for 100 pieces',
    parallel: 500,
    rounds: [{ stock: [100], orders: repeat(500, () => [{ product: 0, quantity: 1 }]) }],
  },
  {
    title: 'Enough for everyone: 200 parallel orders of 2 pieces, 400 in stock',
    parallel: 200,
    rounds: [{ stock: [400], orders: repeat(200, () => [{ product: 0, quantity: 2 }]) }],
  },
  {
    title: 'Mixed orders: one or two products, 1 to 3 pieces, 20 orders at a time',
    // As many as two copies of the API can write at once. A longer queue would only add waiting
    // time when the transactions get in each other's way.
    parallel: 20,
    rounds: [
      // The moment when a product runs out is short, so a few rounds could miss a mistake in it.
      ...repeat(24, (round) => ({
        label: 'too little stock',
        stock: [24, 24],
        orders: mixedOrders(round),
      })),
      // Here nobody can take the place of a buyer who was refused by mistake.
      ...repeat(6, (round) => ({
        label: 'exactly enough',
        stock: [72, 72],
        orders: mixedOrders(round),
      })),
    ],
  },
];

function repeat<T>(times: number, create: (index: number) => T): T[] {
  return Array.from({ length: times }, (_, index) => create(index));
}

/**
 * 48 orders for 72 pieces of each of two products: only the first, only the second, or both in
 * either sequence, with all combinations of quantities. Every run sends the same orders.
 */
function mixedOrders(round: number): Line[][] {
  return repeat(48, (index) => {
    // Pairs, because every second order goes to the other copy of the API: both get all 24 kinds.
    // The step of 7 mixes the kinds, and every round starts with another one.
    const kind = (Math.floor(index / 2) * 7 + round) % 24;
    const quantity = 1 + (Math.floor(kind / 4) % 3);
    const otherQuantity = 1 + ((quantity + Math.floor(kind / 12)) % 3);
    const first = { product: 0, quantity };
    const second = { product: 1, quantity: otherQuantity };
    switch (kind % 4) {
      case 0:
        return [first];
      case 1:
        return [second];
      case 2:
        return [first, second];
      default:
        return [second, first];
    }
  });
}

/** `unexpected` is any other status, for example a 409 without the code OUT_OF_STOCK. */
type Outcome = 'accepted' | 'refused' | 'serverError' | 'unanswered' | 'unexpected';

interface Answer {
  outcome: Outcome;
  /** For messages. */
  description: string;
}

interface SentOrder {
  buyerId: number;
  items: CreateOrderItemDto[];
  answer: Answer;
}

interface SavedLine {
  buyerId: number;
  /** Null in an order without items. */
  productId: number | null;
  quantity: number | null;
}

interface ProductSale {
  id: number;
  label?: string;
  before: number;
  after: number;
  ordered: number;
}

interface Sale {
  orders: SentOrder[];
  products: ProductSale[];
  savedLines: SavedLine[];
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
  let everyoneAnswered = true;
  let cleaned: boolean;
  try {
    for (const scenario of SCENARIOS) {
      console.log(`${scenario.title}...`);
      const sale = await runSale(dataSource, apiUrls, scenario);
      results.push(judge(scenario, sale));
      everyoneAnswered &&= withOutcome(sale, 'unanswered').length === 0;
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
    everyoneAnswered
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
  { rounds, parallel }: Scenario,
): Promise<Sale> {
  const stock = rounds.flatMap((round) => round.stock);
  const productIds = await createProducts(dataSource, stock);
  const buyerIds = await createBuyers(dataSource, rounds.flatMap(({ orders }) => orders).length);

  // The products and buyers were created in this order, round after round.
  const labels = rounds.flatMap((round) => round.stock.map(() => round.label));
  let firstProduct = 0;
  const baskets = rounds.flatMap((round) => {
    const offset = firstProduct;
    firstProduct += round.stock.length;
    return round.orders.map((lines) =>
      lines.map(({ product, quantity }) => ({
        productId: productIds[offset + product] ?? 0,
        quantity,
      })),
    );
  });

  const orders = await sendOrders(apiUrls, buyerIds, baskets, parallel);
  const savedLines = await readSavedLines(dataSource, buyerIds);
  const stockAfter = await readStock(dataSource, productIds);
  return {
    orders,
    savedLines,
    products: productIds.map((id, index) => ({
      id,
      label: labels[index],
      before: stock[index] ?? 0,
      after: stockAfter.get(id) ?? 0,
      ordered: savedLines
        .filter(({ productId }) => productId === id)
        .reduce((sum, { quantity }) => sum + (quantity ?? 0), 0),
    })),
  };
}

/** One order per buyer. Every second one goes to the other copy of the API. */
async function sendOrders(
  apiUrls: string[],
  buyerIds: number[],
  baskets: CreateOrderItemDto[][],
  parallel: number,
): Promise<SentOrder[]> {
  const sent: SentOrder[] = [];
  const queue = baskets.entries();
  let broken = false;
  const worker = async (): Promise<void> => {
    for (const [index, items] of queue) {
      const buyerId = buyerIds[index] ?? 0;
      const answer = await placeOrder(apiUrls[index % apiUrls.length] ?? '', buyerId, items);
      sent.push({ buyerId, items, answer });
      // After an error the verdict is clear, so the remaining orders are not sent.
      broken ||= answer.outcome === 'serverError' || answer.outcome === 'unanswered';
      if (broken) return;
    }
  };
  await Promise.all(repeat(parallel, worker));
  return sent;
}

function readSavedLines(dataSource: DataSource, buyerIds: number[]): Promise<SavedLine[]> {
  return dataSource.query<SavedLine[]>(
    `SELECT o.user_id AS "buyerId", i.product_id AS "productId", i.quantity
     FROM orders AS o
     LEFT JOIN order_items AS i ON i.order_id = o.id
     WHERE o.user_id = ANY ($1)`,
    [buyerIds],
  );
}

async function readStock(
  dataSource: DataSource,
  productIds: number[],
): Promise<Map<number, number>> {
  const rows = await dataSource.query<{ id: number; stock: number }[]>(
    'SELECT id, stock FROM products WHERE id = ANY ($1)',
    [productIds],
  );
  return new Map(rows.map(({ id, stock }) => [id, stock]));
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
    return classify(response.status, await response.text());
  } catch {
    return { outcome: 'unanswered', description: 'a timeout or a broken connection' };
  }
}

function classify(status: number, body: string): Answer {
  if (status === 201) return { outcome: 'accepted', description: '201' };
  if (status >= 500) return { outcome: 'serverError', description: String(status) };
  const code = errorCode(body);
  return {
    outcome: status === 409 && code === 'OUT_OF_STOCK' ? 'refused' : 'unexpected',
    description: `${status} ${code ?? 'without a code'}`,
  };
}

function errorCode(body: string): string | undefined {
  try {
    return (JSON.parse(body) as { code?: string } | null)?.code;
  } catch {
    return undefined;
  }
}

function withOutcome({ orders }: Sale, outcome: Outcome): SentOrder[] {
  return orders.filter(({ answer }) => answer.outcome === outcome);
}

function judge({ title, rounds }: Scenario, sale: Sale): CheckResult {
  const problems = [
    ...findWrongAnswers(sale),
    ...findStockProblems(sale, rounds.length > 1),
    ...findUnsavedOrders(sale),
  ];
  const count = (outcome: Outcome) => withOutcome(sale, outcome).length;
  const counts = [
    `orders sent: ${sale.orders.length}`,
    `accepted: ${count('accepted')}`,
    `refused: ${count('refused')}`,
    `errors 5xx: ${count('serverError')}`,
    `other: ${count('unanswered') + count('unexpected')}`,
  ];
  return {
    title,
    passed: problems.length === 0,
    detail: [
      `${counts.join('; ')}.`,
      ...describeStock(sale.products),
      ...problems.map(({ text }) => text),
    ].join('\n   '),
    hint: problems.map(({ hint }) => hint).join('\n   Hint: '),
  };
}

/** One line per kind of round, with the totals of all its products. */
function describeStock(products: ProductSale[]): string[] {
  const labels = [...new Set(products.map(({ label }) => label))];
  return labels.map((label) => {
    const group = products.filter((product) => product.label === label);
    const total = (key: 'before' | 'after' | 'ordered') =>
      group.reduce((sum, product) => sum + product[key], 0);
    const name = label === undefined ? 'Stock' : `Rounds with ${label}: stock`;
    return `${name} ${total('before')} → ${total('after')}, pieces in orders: ${total('ordered')}.`;
  });
}

function findWrongAnswers(sale: Sale): Problem[] {
  const problems: Problem[] = [];
  const serverErrors = withOutcome(sale, 'serverError');
  if (serverErrors.length > 0) {
    problems.push({
      text: `Server errors: ${serverErrors.length}. A buyer has to get either an order or a clear refusal.`,
      hint: 'Find the error in docker compose logs api. The second copy of the API writes no log, so if there is no error, run make check again. What did the database refuse to do, and what should the API do with such an answer?',
    });
  }

  const unanswered = withOutcome(sale, 'unanswered');
  if (unanswered.length > 0) {
    problems.push({
      text: `Requests without an answer: ${unanswered.length}. The connection broke or ${REQUEST_TIMEOUT_MS / 1000} s passed.`,
      hint: 'What does a request wait for, and what does it hold while it waits? Think of rows and of connections in the pool.',
    });
  }

  const unexpected = withOutcome(sale, 'unexpected');
  if (unexpected.length > 0) {
    problems.push({
      text: `Unexpected answers: ${unexpected.length}, for example ${unexpected[0]?.answer.description}.`,
      hint: 'The API contract has not changed: 201 for an order, 409 with the code OUT_OF_STOCK when there is not enough stock.',
    });
  }

  // The stock only goes down during a sale, so what is left at the end was there all the time. If
  // the stock and the orders disagree, the smaller number counts.
  const left = new Map(
    sale.products.map(({ id, before, after, ordered }) => [id, Math.min(after, before - ordered)]),
  );
  const wronglyRefused = withOutcome(sale, 'refused').filter(({ items }) =>
    items.every(({ productId, quantity }) => quantity <= (left.get(productId) ?? 0)),
  );
  if (wronglyRefused.length > 0) {
    problems.push({
      text: `Wrongly refused: ${wronglyRefused.length} buyers. Everything they wanted is still in stock.`,
      hint: 'Which situations end in OUT_OF_STOCK in your code? Only a real shortage should. What should happen to an order that ran into another one while there is still stock?',
    });
  }
  return problems;
}

function findStockProblems({ products }: Sale, mixed: boolean): Problem[] {
  const oversold = products.reduce(
    (sum, { before, ordered }) => sum + Math.max(0, ordered - before),
    0,
  );
  const alsoMixed = mixed
    ? ' Do the same for two orders that differ: in the quantity, or with only one product in common.'
    : '';
  if (oversold > 0) {
    return [
      {
        text: `Oversold: ${oversold} pieces that the shop never had.`,
        hint: `Follow two orders that arrive at the same moment, step by step. What does each of them know about the stock when it decides?${alsoMixed}`,
      },
    ];
  }
  if (products.some(({ before, after, ordered }) => before - after !== ordered)) {
    return [
      {
        text: 'The stock went down by a different number of pieces than the orders contain.',
        hint: `What happens to a change of the stock if another order writes at the same moment, or if its own order fails halfway? Follow the steps.${alsoMixed}`,
      },
    ];
  }
  return [];
}

/** An accepted order is saved exactly as it was sent, any other one is not saved at all. */
function findUnsavedOrders({ orders, savedLines }: Sale): Problem[] {
  const describe = (lines: { productId: number | null; quantity: number | null }[]) =>
    lines
      .map(({ productId, quantity }) => `${productId}: ${quantity}`)
      .sort()
      .join();
  const wrong = orders.filter(({ buyerId, items, answer }) => {
    // Without an answer nobody knows what happened to the order.
    if (answer.outcome === 'unanswered') return false;
    const saved = savedLines.filter((line) => line.buyerId === buyerId);
    return describe(saved) !== describe(answer.outcome === 'accepted' ? items : []);
  });
  if (wrong.length === 0) return [];
  return [
    {
      text: `Orders that are saved differently from the answer of the API: ${wrong.length}.`,
      hint: 'A refused order must leave nothing behind, and an accepted one must be saved in full.',
    },
  ];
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
