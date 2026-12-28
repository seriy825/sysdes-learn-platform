import { setImmediate, setTimeout as sleep } from 'node:timers/promises';
import { isDeepStrictEqual } from 'node:util';
import type { DataSource } from 'typeorm';
import { percentile, runLoad } from './lib/load-test.js';
import type { CheckReport, CheckResult } from './lib/report.js';
import {
  type CheckContext,
  checkOrderCreation,
  countUsers,
  EMPTY_USER,
  latencyResult,
} from './lib/shop.js';

/** Low product ids are the popular ones in the seed. */
const POPULAR_PRODUCTS = 1000;
const P95_THRESHOLD_MS = 30;
const MAX_STATEMENTS_PER_VIEW = 0.3;
const LOAD = { concurrency: 10, seconds: 5 };
/** One of so many requests of the mixed load changes a price. */
const REQUESTS_PER_PRICE_CHANGE = 100;
const WARM_PRODUCTS = 5;
const RACE = { roundsPerKind: 20, views: 8, settleMs: 50 };

interface PageState {
  id: number;
  priceCents: number;
  stock: number;
}

interface FullPage extends PageState {
  name: string;
  description: string;
  createdAt: string;
  boughtTogether: { id: number; name: string }[];
}

class Shop {
  /** Products whose price or stock the check has changed. */
  readonly touched = new Set<number>();

  constructor(
    readonly dataSource: DataSource,
    private readonly apiUrl: string,
  ) {}

  private readonly view = (id: number): Promise<Response> =>
    fetch(`${this.apiUrl}/api/products/${id}`);

  /** For the load: an answer about another product counts as an error. */
  readonly viewPopular = async (): Promise<Response> => {
    const id = popularProduct();
    const response = await this.view(id);
    if (!response.ok) return response;
    const page = (await response.json()) as PageState | null;
    return page?.id === id ? new Response() : Response.error();
  };

  async page(id: number): Promise<FullPage> {
    const response = await this.view(id);
    if (!response.ok) throw new Error(`GET /api/products/${id} returned ${response.status}.`);
    return (await response.json()) as FullPage;
  }

  sendPrice(id: number, priceCents: number): Promise<Response> {
    this.touched.add(id);
    return fetch(`${this.apiUrl}/api/products/${id}`, {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ priceCents }),
    });
  }

  async changePrice(id: number, priceCents: number): Promise<void> {
    const response = await this.sendPrice(id, priceCents);
    await response.arrayBuffer();
    if (!response.ok) throw new Error(`PATCH /api/products/${id} returned ${response.status}.`);
  }

  async order(productIds: number[]): Promise<void> {
    for (const id of productIds) this.touched.add(id);
    const response = await fetch(`${this.apiUrl}/api/orders`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'X-User-Id': String(EMPTY_USER) },
      body: JSON.stringify({ items: productIds.map((productId) => ({ productId, quantity: 1 })) }),
    });
    await response.arrayBuffer();
    if (!response.ok) throw new Error(`POST /api/orders returned ${response.status}.`);
  }

  /** What the database holds, whatever the pages say. */
  stored(ids: number[]): Promise<PageState[]> {
    return this.dataSource.query<PageState[]>(
      `SELECT id, price_cents AS "priceCents", stock FROM products WHERE id = ANY($1) ORDER BY id`,
      [ids],
    );
  }

  /** The whole pages, calculated here and not by the code of the lesson. */
  async expectedPages(ids: number[]): Promise<FullPage[]> {
    const rows = await this.dataSource.query<object[]>(
      `WITH pairs AS (
         SELECT own.product_id, other.product_id AS other_id,
                count(DISTINCT own.order_id) AS orders
         FROM order_items AS own
         JOIN order_items AS other USING (order_id)
         WHERE own.product_id = ANY($1) AND other.product_id <> own.product_id
         GROUP BY own.product_id, other.product_id
       ),
       ranked AS (
         SELECT product_id, other_id,
                row_number() OVER (PARTITION BY product_id ORDER BY orders DESC, other_id) AS place
         FROM pairs
       )
       SELECT p.id, p.name, p.description, p.price_cents AS "priceCents", p.stock,
              p.created_at AS "createdAt",
              coalesce(
                json_agg(json_build_object('id', o.id, 'name', o.name) ORDER BY r.place)
                  FILTER (WHERE o.id IS NOT NULL),
                '[]'
              ) AS "boughtTogether"
       FROM products AS p
       LEFT JOIN ranked AS r ON r.product_id = p.id AND r.place <= 4
       LEFT JOIN products AS o ON o.id = r.other_id
       WHERE p.id = ANY($1)
       GROUP BY p.id
       ORDER BY p.id`,
      [ids],
    );
    return JSON.parse(JSON.stringify(rows)) as FullPage[];
  }
}

export async function runChecks(context: CheckContext): Promise<CheckReport> {
  await countUsers(context);
  const shop = new Shop(context.dataSource, context.apiUrl);
  const popularIds = Array.from({ length: POPULAR_PRODUCTS }, (_, index) => index + 1);
  const products = await shop.stored(popularIds);
  const unopened = await pickUnopened(shop.dataSource);
  const lastOrderId = await maxOrderId(shop.dataSource);

  try {
    console.log(`Opening each of the ${POPULAR_PRODUCTS} popular pages twice...`);
    const content = await checkContent(shop, popularIds);

    console.log(`Applying load: ${LOAD.concurrency} parallel requests, 2 × ${LOAD.seconds} s...`);
    const reads = await runLoad(shop.viewPopular, LOAD);
    const work = await checkDatabaseWork(shop, products);

    console.log('Changing prices, buying products and comparing the pages with the database...');
    const inStock = products.filter((product) => product.stock > RACE.roundsPerKind + 1);
    const price = await checkPrice(shop, inStock.slice(0, WARM_PRODUCTS));
    const stock = await checkStock(shop, inStock.slice(0, WARM_PRODUCTS));
    const race = await checkRace(shop, inStock[0], unopened);

    console.log('Checking that an order can be created...\n');
    return {
      results: [
        {
          ...latencyResult('p95 of popular product pages', reads, P95_THRESHOLD_MS),
          hint:
            reads.failures > 0
              ? 'The API answers with errors or with another product. Look at docker compose logs api.'
              : 'Compare calls and mean time in make top-queries. Can the plan of the top query get much better, or is the number of calls the problem?',
        },
        work,
        price,
        stock,
        race,
        await checkOrderCreation(context),
        content,
      ],
    };
  } finally {
    await restore(shop, [...products, ...unopened], lastOrderId);
  }
}

/** Zipf with exponent 1: product n is viewed 1/n times as often as product 1. */
const popularProduct = (() => {
  let sum = 0;
  const cumulative = Array.from({ length: POPULAR_PRODUCTS }, (_, index) => {
    sum += 1 / (index + 1);
    return sum;
  });
  return (): number => {
    const point = Math.random() * sum;
    return 1 + cumulative.findIndex((value) => value > point);
  };
})();

/** Compares every popular page with the database, field by field, when it is new and when it is warm. */
async function checkContent(shop: Shop, ids: number[]): Promise<CheckResult> {
  const expected = await shop.expectedPages(ids);
  const openAll = async (): Promise<string[]> => {
    const wrong: string[] = [];
    let next = 0;
    const worker = async (): Promise<void> => {
      for (let page = expected[next++]; page; page = expected[next++]) {
        const shown = await shop.page(page.id);
        if (!isDeepStrictEqual(shown, page)) wrong.push(describeDifference(shown, page));
      }
    };
    await Promise.all(Array.from({ length: LOAD.concurrency }, worker));
    return wrong;
  };
  const first = await openAll();
  const second = await openAll();
  const example = first[0] ?? second[0];
  return {
    title: 'Pages are complete and match the database',
    passed: example === undefined,
    detail: example
      ? `Wrong pages of ${expected.length}: ${first.length} on the first view, ${second.length} on the second. For example, ${example}.`
      : `${expected.length} pages were compared twice, every field was right.`,
    hint: 'The response must stay as it was at the start. If the data was changed with make reset or with SQL, or an earlier check failed, the cache may still hold old pages: empty it and run the check again.',
  };
}

function describeDifference(shown: FullPage, expected: FullPage): string {
  const fields = new Set([...Object.keys(expected), ...Object.keys(shown)]) as Set<keyof FullPage>;
  const field = [...fields].find((name) => !isDeepStrictEqual(shown[name], expected[name]));
  if (!field) return `product ${expected.id} differs`;
  return `product ${expected.id} has ${field} ${JSON.stringify(shown[field])} instead of ${JSON.stringify(expected[field])}`;
}

async function checkDatabaseWork(shop: Shop, products: PageState[]): Promise<CheckResult> {
  let priceChanges = 0;
  const before = await countStatements(shop.dataSource);
  const { requests, failures } = await runLoad((index) => {
    if (index % REQUESTS_PER_PRICE_CHANGE !== 0) return shop.viewPopular();
    priceChanges += 1;
    const product = products[popularProduct() - 1];
    if (!product) throw new Error('Popular products are missing. Run make reset.');
    return shop.sendPrice(product.id, product.priceCents + priceChanges);
  }, LOAD);
  const statements = (await countStatements(shop.dataSource)) - before;

  const views = requests - priceChanges;
  const perView = statements / views;
  return {
    title: 'Most page views do not reach the database',
    passed: failures === 0 && perView <= MAX_STATEMENTS_PER_VIEW,
    detail: `${perView.toFixed(2)} SQL statements per page view, up to ${MAX_STATEMENTS_PER_VIEW} allowed. Page views: ${views}, price changes: ${priceChanges}, errors: ${failures}.`,
    hint:
      failures > 0
        ? 'The API answers with errors or with another product. Look at docker compose logs api.'
        : 'Which SQL does one page view still run, and how often does the answer differ from the previous one? If the pages are fast without price changes, look at what one price change costs: how many other pages does it remove, and how soon is the page of this product cached again?',
  };
}

async function checkPrice(shop: Shop, products: PageState[]): Promise<CheckResult> {
  const wrong: string[] = [];
  for (const { id, priceCents } of products) {
    await warm(shop, [id]);
    await shop.changePrice(id, priceCents + 1000);
    const shown = (await shop.page(id)).priceCents;
    if (shown !== priceCents + 1000) {
      wrong.push(`product ${id} shows ${shown} instead of ${priceCents + 1000}`);
    }
  }
  return {
    title: 'A page shows a new price at once',
    passed: wrong.length === 0,
    detail:
      wrong.length === 0
        ? `${products.length} prices changed, the next view of each page had the new price.`
        : `After ${products.length} price changes, wrong pages: ${wrong.length}. For example, ${wrong[0]}, in cents.`,
    hint: 'The page is a copy of data that has changed. Who should tell the copy about it, and at which moment?',
  };
}

async function checkStock(shop: Shop, products: PageState[]): Promise<CheckResult> {
  const ids = products.map((product) => product.id);
  await warm(shop, ids);
  await shop.order(ids);
  const wrong: string[] = [];
  for (const { id, stock } of await shop.stored(ids)) {
    const shown = (await shop.page(id)).stock;
    if (shown !== stock) wrong.push(`product ${id} shows ${shown} instead of ${stock}`);
  }
  return {
    title: 'A page shows the new stock after an order at once',
    passed: wrong.length === 0,
    detail:
      wrong.length === 0
        ? `One order of ${ids.length} products, the next view of each page had the new stock.`
        : `After one order of ${ids.length} products, wrong pages: ${wrong.length}. For example, ${wrong[0]}.`,
    hint: 'Find every place in the code that writes the columns a product page shows.',
  };
}

async function checkRace(
  shop: Shop,
  popular: PageState | undefined,
  unopened: PageState[],
): Promise<CheckResult> {
  if (!popular) throw new Error('No popular product has enough stock. Run make reset.');
  const rounds = RACE.roundsPerKind;
  const changePrice = (product: PageState) => shop.changePrice(product.id, ++product.priceCents);
  const order = (product: PageState) => shop.order([product.id]);
  // Copies, because the rounds change the prices in them and restore() needs the original ones.
  const products = unopened.map((product) => ({ ...product }));

  const popularPrice = await raceOnPopular(shop, { ...popular }, changePrice);
  const popularOrder = await raceOnPopular(shop, { ...popular }, order);
  const newPrice = await raceOnUnopened(shop, products.slice(0, rounds), changePrice);
  const newOrder = await raceOnUnopened(shop, products.slice(rounds), order);
  return {
    title: 'A page is right after a change that overlaps with views',
    passed: popularPrice + popularOrder + newPrice + newOrder === 0,
    detail: `Rounds that left an old page behind: ${popularPrice} of ${rounds} with a price change, ${popularOrder} of ${rounds} with an order. On pages that nobody had opened before: ${newPrice} of ${rounds} and ${newOrder} of ${rounds}.`,
    hint: 'Write down the steps of one view and one change on two timelines. The view finds no page, reads the database before the change and finishes after it. What does it leave behind?',
  };
}

type Change = (product: PageState) => Promise<void>;

/**
 * Many views of one product, and a change that comes a little later in every round. A price change
 * before each round makes most applications load the page again.
 */
async function raceOnPopular(shop: Shop, product: PageState, change: Change): Promise<number> {
  let old = 0;
  let loadingMs = 0;
  for (let round = 0; round < RACE.roundsPerKind; round++) {
    await shop.changePrice(product.id, ++product.priceCents);
    const delay = loadingMs * ((round % 10) / 10);
    const [, ...durations] = await Promise.all([
      sleep(delay).then(() => change(product)),
      ...Array.from({ length: RACE.views }, () => measure(() => shop.page(product.id))),
    ]);
    loadingMs = Math.max(...durations);
    if (await leftOldPage(shop, product.id)) old += 1;
  }
  return old;
}

/**
 * A new product in every round, one that nobody has opened. Its page is not cached, whatever the
 * application does with cached pages when something changes. Half of the rounds have one view, the
 * other half two at once, because an application may cache a page only from its second view.
 */
async function raceOnUnopened(shop: Shop, products: PageState[], change: Change): Promise<number> {
  const half = products.length / 2;
  const oneView = await raceOnFirstViews(shop, products.slice(0, half), change, 1);
  const twoViews = await raceOnFirstViews(shop, products.slice(half), change, 2);
  return oneView + twoViews;
}

/**
 * An old page is most likely when the change ends just before the views do. An order takes longer
 * than a view, a price change does not. So the views and the change start at times that should let
 * the change end after 70% to 110% of the usual duration of the views.
 */
async function raceOnFirstViews(
  shop: Shop,
  products: PageState[],
  change: Change,
  viewsAtOnce: number,
): Promise<number> {
  let old = 0;
  const views: number[] = [];
  const changes: number[] = [];
  const viewAll = (id: number) =>
    Promise.all(Array.from({ length: viewsAtOnce }, () => shop.page(id)));
  for (const [round, product] of products.entries()) {
    const endOfChange = 0.7 + (round % 5) / 10;
    const viewLater = medianOf(changes) - medianOf(views) * endOfChange;
    const [viewed, changed] = await Promise.all([
      waitFor(viewLater).then(() => measure(() => viewAll(product.id))),
      waitFor(-viewLater).then(() => measure(() => change(product))),
    ]);
    views.push(viewed);
    changes.push(changed);
    if (await leftOldPage(shop, product.id)) old += 1;
  }
  return old;
}

/**
 * As soon as all requests of a round have finished, the page must match the database, and so it
 * must a moment later: a view may store its page after it has answered.
 */
async function leftOldPage(shop: Shop, id: number): Promise<boolean> {
  const isOld = async (): Promise<boolean> => {
    const shown = await shop.page(id);
    const [stored] = await shop.stored([id]);
    return shown.priceCents !== stored?.priceCents || shown.stock !== stored.stock;
  };
  const oldAtOnce = await isOld();
  await sleep(RACE.settleMs);
  return oldAtOnce || (await isOld());
}

/** Waits for parts of a millisecond, which setTimeout() cannot do. */
async function waitFor(ms: number): Promise<void> {
  const end = performance.now() + ms;
  while (performance.now() < end) await setImmediate();
}

const medianOf = (values: number[]): number => (values.length > 0 ? percentile(values, 0.5) : 0);

async function measure(action: () => Promise<unknown>): Promise<number> {
  const startedAt = performance.now();
  await action();
  return performance.now() - startedAt;
}

/**
 * Products outside the popular ones, one for each round. Every run takes others, also when it
 * starts right after the previous one: the choice moves on by two products per second.
 */
async function pickUnopened(dataSource: DataSource): Promise<PageState[]> {
  const count = 2 * RACE.roundsPerKind;
  const rows = await dataSource.query<PageState[]>(
    `SELECT id, price_cents AS "priceCents", stock FROM products
     WHERE id > $1 AND id <= (SELECT max(id) FROM products) / 2 AND stock > 0
     ORDER BY id`,
    [POPULAR_PRODUCTS],
  );
  if (rows.length < count) throw new Error('Not enough products. Run make reset PROFILE=medium.');
  const first = (Math.floor(Date.now() / 1000) * 2) % rows.length;
  return [...rows.slice(first), ...rows.slice(0, first)].slice(0, count);
}

async function warm(shop: Shop, ids: number[]): Promise<void> {
  for (const id of [...ids, ...ids]) await shop.page(id);
}

async function countStatements(dataSource: DataSource): Promise<number> {
  const [row] = await dataSource.query<{ calls: string }[]>(
    `SELECT sum(calls) AS calls FROM pg_stat_statements
     WHERE dbid = (SELECT oid FROM pg_database WHERE datname = current_database())`,
  );
  return Number(row?.calls);
}

async function maxOrderId(dataSource: DataSource): Promise<number> {
  const [row] = await dataSource.query<{ id: number }[]>(
    'SELECT coalesce(max(id), 0) AS id FROM orders',
  );
  return row?.id ?? 0;
}

/**
 * Orders and stock go back with SQL, which no cache notices. Prices go back through the API after
 * that, so the application itself refreshes every page that the check has changed.
 */
async function restore(shop: Shop, products: PageState[], lastOrderId: number): Promise<void> {
  const { dataSource } = shop;
  await dataSource.transaction(async (manager) => {
    const orders = 'SELECT id FROM orders WHERE user_id = $1 AND id > $2';
    await manager.query(
      `UPDATE products AS p SET stock = p.stock + bought.quantity
       FROM (
         SELECT product_id, sum(quantity) AS quantity FROM order_items
         WHERE order_id IN (${orders}) GROUP BY product_id
       ) AS bought
       WHERE p.id = bought.product_id`,
      [EMPTY_USER, lastOrderId],
    );
    await manager.query(`DELETE FROM order_items WHERE order_id IN (${orders})`, [
      EMPTY_USER,
      lastOrderId,
    ]);
    await manager.query('DELETE FROM orders WHERE user_id = $1 AND id > $2', [
      EMPTY_USER,
      lastOrderId,
    ]);
  });

  const changed = products.filter((product) => shop.touched.has(product.id));
  try {
    for (const { id, priceCents } of changed) {
      // Two changes, because an application may ignore a price that is already set.
      await shop.changePrice(id, priceCents + 1);
      await shop.changePrice(id, priceCents);
    }
  } catch {
    console.error(
      'The API stopped answering. The database is restored, but cached pages may show the prices of this check until they expire.',
    );
  }
  await dataSource.query(
    `UPDATE products AS p SET price_cents = old.price_cents
     FROM unnest($1::bigint[], $2::integer[]) AS old (id, price_cents)
     WHERE p.id = old.id AND p.price_cents <> old.price_cents`,
    [changed.map((product) => product.id), changed.map((product) => product.priceCents)],
  );
}
