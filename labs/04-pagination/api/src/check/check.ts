import type { DataSource } from 'typeorm';
import { runLoad } from './lib/load-test.js';
import type { CheckReport, CheckResult } from './lib/report.js';
import { type CheckContext, checkOrderCreation, latencyResult } from './lib/shop.js';

const PAGE_SIZE = 24;
const WALK_PAGE_SIZE = 100;
const WALK_BUDGET_SECONDS = 60;
/** Points of the feed where pages are measured, as a share of its length. */
const DEPTHS = [0.1, 0.25, 0.5, 0.75, 0.9, 0.99] as const;
const P95_THRESHOLD_MS = 40;
const MAX_DATABASE_PAGES = 500;
const LOAD = { concurrency: 5, seconds: 5 };
const TEMPORARY_PRODUCT = 'Temporary product of make check.';

type Item = { id: number } & Record<string, unknown>;

/** The API has either page numbers or cursors. The check follows whichever the response offers. */
interface FeedPage {
  items: Item[];
  hasNext?: boolean;
  nextCursor?: string | null;
}

interface Feed {
  apiUrl: string;
  usesCursors: boolean;
  /** Ids of all products in the order that the feed must have. */
  expected: number[];
}

interface Position {
  /** How many products of the feed come before this page. */
  depth: number;
  query: string;
}

/** A cursor and the last product of the page that it came with. */
interface Cursor {
  cursor: string;
  lastId: number;
}

interface Walk {
  result: CheckResult;
  positions: Position[];
  /** A real cursor, to make damaged ones from it. */
  sample?: Cursor;
}

export async function runChecks(context: CheckContext): Promise<CheckReport> {
  const { dataSource, apiUrl } = context;
  // A check that was interrupted could not clean up after itself.
  await removeTemporaryProducts(dataSource);
  const expected = await feedOrder(dataSource);
  if (expected.length < 100_000) {
    throw new Error('There are too few products for this lesson. Run make reset.');
  }
  const first = await getPage(apiUrl, `limit=${PAGE_SIZE}`);
  const feed: Feed = { apiUrl, expected, usesCursors: first.nextCursor !== undefined };

  console.log(
    feed.usesCursors
      ? `The API returns nextCursor. Following it through ${format(expected.length)} products, up to ${WALK_BUDGET_SECONDS} s...`
      : 'The API uses page numbers. Reading pages in different parts of the feed...',
  );
  const walk = feed.usesCursors ? await walkCursors(feed) : await samplePages(feed);

  const fields = await productFields(dataSource, feed, first, walk.positions);

  console.log('Counting the work of the database...');
  const work = await databaseWork(dataSource, feed, walk.positions);

  console.log(`Applying load: ${LOAD.concurrency} parallel requests, ${LOAD.seconds} s...`);
  const firstPage = () => fetchProducts(apiUrl, `limit=${PAGE_SIZE}`);
  await runLoad(firstPage, { ...LOAD, seconds: 2 });
  const firstPages = latencyResult(
    'p95 of the first page under load',
    await runLoad(firstPage, LOAD),
    P95_THRESHOLD_MS,
  );
  const deepPages = await deepLatency(feed, walk.positions);

  console.log('Adding and deleting products between two pages...');
  const added = await productsAdded(dataSource, feed);
  const deleted = await productsDeleted(dataSource, feed);
  const invalid = await invalidCursors(feed, walk.sample);

  console.log('Checking that an order can be created...\n');
  return {
    results: [
      firstPages,
      deepPages,
      work,
      walk.result,
      fields,
      added,
      deleted,
      invalid,
      await checkOrderCreation(context),
    ],
  };
}

const format = (value: number): string => value.toLocaleString('en-US');

function fetchProducts(apiUrl: string, query: string): Promise<Response> {
  return fetch(`${apiUrl}/api/products?${query}`);
}

async function getPage(apiUrl: string, query: string): Promise<FeedPage> {
  const response = await fetchProducts(apiUrl, query);
  if (!response.ok) {
    await response.arrayBuffer();
    throw new Error(`GET /api/products?${query} returned ${response.status}`);
  }
  const page = (await response.json()) as FeedPage;
  if (!Array.isArray(page.items)) {
    throw new Error(`GET /api/products?${query} returned no array of items`);
  }
  return page;
}

const messageOf = (error: unknown): string =>
  error instanceof Error ? error.message : String(error);

const cursorQuery = (cursor: string, limit: number): string =>
  `limit=${limit}&cursor=${encodeURIComponent(cursor)}`;

async function feedOrder(dataSource: DataSource, limit?: number): Promise<number[]> {
  const rows = await dataSource.query<{ id: number }[]>(
    'SELECT id FROM products ORDER BY created_at DESC, id DESC LIMIT $1',
    [limit ?? null],
  );
  return rows.map((row) => row.id);
}

/** Follows the cursors from the start to the end and compares the result with the database. */
async function walkCursors(feed: Feed): Promise<Walk> {
  const { apiUrl, expected } = feed;
  const { ids, cursors, stopped, emptyEnd } = await readFeed(feed);
  const problems = stopped ? [stopped] : [];

  const unique = new Set(ids);
  if (!stopped && unique.size < expected.length) {
    problems.push(`${format(expected.length - unique.size)} products were never returned`);
  } else if (emptyEnd) {
    problems.push(
      'the last page is empty: nextCursor must be null when nothing comes after a page',
    );
  }
  if (ids.length > unique.size) {
    problems.push(`${format(ids.length - unique.size)} products were returned again`);
  }
  const difference = ids.findIndex((id, index) => id !== expected[index]);
  if (difference >= 0) {
    problems.push(
      `the order differs from "newest first, ties by id" from product number ${format(difference + 1)} on`,
    );
  }

  const rankOf = new Map(expected.map((id, rank) => [id, rank]));
  let positions = cursors.map(({ cursor, lastId }) => ({
    depth: (rankOf.get(lastId) ?? 0) + 1,
    query: cursorQuery(cursor, PAGE_SIZE),
  }));
  try {
    if (problems.length === 0) problems.push(...(await otherLimits(feed, positions, cursors)));
    else if (positions[0]) await getPage(apiUrl, positions[0].query);
  } catch (error) {
    problems.push(
      `a cursor made with limit=${WALK_PAGE_SIZE} fails with another limit: ${messageOf(error)}`,
    );
    positions = [];
  }

  return {
    positions,
    sample: cursors[0],
    result: walkResult(
      problems,
      `Cursors led through all ${format(expected.length)} products, ${WALK_PAGE_SIZE} per page.`,
    ),
  };
}

async function readFeed({ apiUrl, expected }: Feed) {
  const ids: number[] = [];
  const cursors: Cursor[] = [];
  const deadline = performance.now() + WALK_BUDGET_SECONDS * 1000;
  let query = `limit=${WALK_PAGE_SIZE}`;
  let stopped: string | undefined;
  let emptyEnd = false;

  while (!stopped) {
    try {
      const { items, nextCursor } = await getPage(apiUrl, query);
      for (const { id } of items) ids.push(id);
      const lastId = items.at(-1)?.id;
      if (lastId === undefined) {
        emptyEnd = true;
        break;
      } else if (nextCursor === null) {
        break;
      } else if (typeof nextCursor !== 'string' || nextCursor === '') {
        stopped = 'nextCursor is neither a string nor null';
      } else if (nextCursor === cursors.at(-1)?.cursor || ids.length > 2 * expected.length) {
        stopped = `the feed does not end: after ${format(ids.length)} products there is still a next page`;
      } else if (performance.now() > deadline) {
        stopped = `only ${format(ids.length)} of ${format(expected.length)} products were read in ${WALK_BUDGET_SECONDS} s`;
      } else {
        cursors.push({ cursor: nextCursor, lastId });
        query = cursorQuery(nextCursor, WALK_PAGE_SIZE);
      }
    } catch (error) {
      stopped = messageOf(error);
    }
  }
  return { ids, cursors, stopped, emptyEnd };
}

/** Uses cursors from the walk with a different limit, also one that ends exactly at the last product. */
async function otherLimits(
  { apiUrl, expected }: Feed,
  positions: Position[],
  cursors: Cursor[],
): Promise<string[]> {
  const problems: string[] = [];
  for (const share of DEPTHS) {
    const position = positions[Math.floor(share * positions.length)];
    if (!position) continue;
    const { items } = await getPage(apiUrl, position.query);
    const same = expected.slice(position.depth, position.depth + PAGE_SIZE);
    const ids = items.map(({ id }) => id);
    if (!sameIds(ids, same)) {
      problems.push(
        `the page after product ${format(position.depth)} is wrong when limit changes from ${WALK_PAGE_SIZE} to ${PAGE_SIZE}`,
      );
    }
  }
  const last = cursors.at(-1);
  if (last) {
    const rest = expected.length - cursors.length * WALK_PAGE_SIZE;
    const { items, nextCursor } = await getPage(apiUrl, cursorQuery(last.cursor, rest));
    if (items.length !== rest || nextCursor !== null) {
      problems.push('a full page that ends exactly at the last product must have nextCursor null');
    }
  }
  return problems;
}

/** Page numbers can be opened directly, so a sample is enough. */
async function samplePages({ apiUrl, expected }: Feed): Promise<Walk> {
  const problems: string[] = [];
  const pageCount = Math.ceil(expected.length / WALK_PAGE_SIZE);
  const pages = new Set([1, ...DEPTHS.map((share) => Math.ceil(share * pageCount)), pageCount]);
  for (const page of pages) {
    const { items, hasNext } = await getPage(apiUrl, `limit=${WALK_PAGE_SIZE}&page=${page}`);
    const start = (page - 1) * WALK_PAGE_SIZE;
    const same = expected.slice(start, start + WALK_PAGE_SIZE);
    if (items.length !== same.length || items.some(({ id }, index) => id !== same[index])) {
      problems.push(`page ${format(page)} does not hold the products it should`);
    }
    if (hasNext !== undefined && hasNext !== page < pageCount) {
      problems.push(`hasNext is wrong on page ${format(page)}`);
    }
  }
  const lastPage = Math.ceil(expected.length / PAGE_SIZE);
  return {
    positions: Array.from({ length: 100 }, (_, index) => {
      const page = Math.max(2, Math.ceil(((index + 1) / 100) * lastPage));
      return { depth: (page - 1) * PAGE_SIZE, query: `limit=${PAGE_SIZE}&page=${page}` };
    }),
    result: walkResult(
      problems,
      `Checked ${pages.size} pages between the first and the last one. While nobody changes the products, page numbers are correct.`,
    ),
  };
}

function walkResult(problems: string[], success: string): CheckResult {
  return {
    title: 'The feed returns every product once, newest first',
    passed: problems.length === 0,
    detail: problems.length === 0 ? success : `Problems: ${problems.join('; ')}.`,
    hint: 'What exactly does the cursor remember, and is it enough to name one place in the feed? Many products share one created_at. Compare how PostgreSQL shows that time in make psql with how JavaScript does. If the time ran out, compare the plans of an early and a deep page.',
  };
}

/** Compares the products of the first and of the deepest page with the database, field by field. */
async function productFields(
  dataSource: DataSource,
  { apiUrl }: Feed,
  first: FeedPage,
  positions: Position[],
): Promise<CheckResult> {
  const pages = [{ name: 'the first page', items: first.items }];
  const deepest = positions.at(-1);
  if (deepest) {
    const { items } = await getPage(apiUrl, deepest.query);
    pages.push({ name: `the page after product ${format(deepest.depth)}`, items });
  }

  let problem: string | undefined;
  for (const { name, items } of pages) {
    const rows = await dataSource.query<Item[]>(
      `SELECT id, name, description, price_cents AS "priceCents", stock,
              (extract(epoch FROM created_at) * 1000)::float8 AS "createdAt"
       FROM products WHERE id = ANY($1::bigint[])`,
      [items.map(({ id }) => id).filter(Number.isSafeInteger)],
    );
    const rowOf = new Map(rows.map((row) => [row.id, row]));
    for (const item of items) {
      const difference = differenceFrom(rowOf.get(item.id), item);
      if (difference) problem ??= `On ${name}, ${difference}`;
    }
  }
  return {
    title: 'The products keep all their fields',
    passed: problem === undefined,
    detail:
      problem ??
      `${pages.length} pages hold the same id, name, description, priceCents, stock and createdAt as the database.`,
    hint: 'The clients read these fields by name. Compare one product of GET /api/products?limit=1 with GET /api/products/:id. Raw SQL returns the names of the columns, not those of the entity.',
  };
}

function differenceFrom(row: Item | undefined, item: Item): string | undefined {
  if (!row) return `a product has the id ${JSON.stringify(item.id)}, which is not in the database.`;
  for (const [field, value] of Object.entries(row)) {
    const actual = item[field];
    if (actual === undefined) return `product ${row.id} has no field ${field}.`;
    if (field === 'createdAt' ? !isSameInstant(actual, Number(value)) : actual !== value) {
      const expected = field === 'createdAt' ? new Date(Number(value)).toISOString() : value;
      return `product ${row.id} has ${field} ${JSON.stringify(actual)}, the database has ${JSON.stringify(expected)}.`;
    }
  }
  return undefined;
}

/** Accepts any text or number that means this time, down to the millisecond. */
function isSameInstant(value: unknown, milliseconds: number): boolean {
  const number = Number(value);
  // Seconds, milliseconds or microseconds since 1970.
  const candidates = Number.isNaN(number)
    ? [Date.parse(String(value))]
    : [number * 1000, number, number / 1000];
  return candidates.some((candidate) => Math.abs(candidate - milliseconds) < 1);
}

/** One page for every share of DEPTHS that the check could get to. */
function pickDepths({ expected }: Feed, positions: Position[]): Position[] {
  return DEPTHS.map((share) =>
    positions.find(({ depth }) => depth >= share * expected.length),
  ).filter((position) => position !== undefined);
}

/** A good number for a part of the feed does not count: the deep end is what matters. */
function wholeFeedOnly(result: CheckResult, feed: Feed, positions: Position[]): CheckResult {
  if (pickDepths(feed, positions).length === DEPTHS.length) return result;
  const reached = positions.reduce((deepest, { depth }) => Math.max(deepest, depth), 0);
  const whole = format(feed.expected.length);
  return {
    ...result,
    passed: false,
    detail:
      reached >= DEPTHS[0] * feed.expected.length
        ? `${result.detail} Deeper than product ${format(reached)} of ${whole} no page could be opened.`
        : `Not measured: no page deeper than product ${format(reached)} of ${whole} could be opened.`,
    hint: result.passed
      ? 'First make the whole feed readable from start to end: the check "The feed returns every product once" says what stops it.'
      : result.hint,
  };
}

async function deepLatency(feed: Feed, positions: Position[]): Promise<CheckResult> {
  const deep = positions.filter(({ depth }) => depth >= DEPTHS[0] * feed.expected.length);
  // The multiplier spreads consecutive requests over the whole feed.
  const load =
    deep.length > 0
      ? await runLoad((index) => {
          const position = deep[(index * 7919) % deep.length] as Position;
          return fetchProducts(feed.apiUrl, position.query);
        }, LOAD)
      : { requests: 0, failures: 0, p95: 0 };
  const result = latencyResult('p95 of deep pages under load', load, P95_THRESHOLD_MS);
  return wholeFeedOnly(result, feed, positions);
}

/** Compares the counters of pg_stat_statements before and after, whatever the queries look like. */
async function databaseWork(
  dataSource: DataSource,
  feed: Feed,
  positions: Position[],
): Promise<CheckResult> {
  const measured: { depth: number; pages: number }[] = [];
  for (const { depth, query } of pickDepths(feed, positions)) {
    const repeats: number[] = [];
    for (let repeat = 0; repeat < 3; repeat += 1) {
      const before = await pagesRead(dataSource);
      await getPage(feed.apiUrl, query);
      repeats.push((await pagesRead(dataSource)) - before);
    }
    // The smallest one: a request from another client can only add to the counters.
    measured.push({ depth, pages: Math.min(...repeats) });
  }
  const worst = measured.reduce((a, b) => (b.pages > a.pages ? b : a), { depth: 0, pages: 0 });
  const result = {
    title: 'The database reads little for a deep page',
    passed: worst.pages <= MAX_DATABASE_PAGES,
    detail: `Pages of 8 KB read for ${PAGE_SIZE} products: up to ${format(worst.pages)}, ${format(worst.depth)} products deep (up to ${MAX_DATABASE_PAGES} allowed).`,
    hint: 'Look at make top-queries, then at EXPLAIN (ANALYZE, BUFFERS) of the query for a page in the middle of the feed. How many rows does it read to return one page, and is the condition an Index Cond or a Filter?',
  };
  return wholeFeedOnly(result, feed, positions);
}

async function pagesRead(dataSource: DataSource): Promise<number> {
  const [row] = await dataSource.query<{ pages: number }[]>(`
    SELECT coalesce(sum(shared_blks_hit + shared_blks_read), 0)::bigint AS pages
    FROM pg_stat_statements
    WHERE dbid = (SELECT oid FROM pg_database WHERE datname = current_database())
      AND query !~ 'pg_stat_statements'
  `);
  return row?.pages ?? 0;
}

async function secondPage({ apiUrl }: Feed, first: FeedPage): Promise<number[]> {
  const query =
    first.nextCursor === undefined
      ? `limit=${PAGE_SIZE}&page=2`
      : cursorQuery(first.nextCursor ?? '', PAGE_SIZE);
  const response = await fetchProducts(apiUrl, query);
  if (!response.ok) {
    await response.arrayBuffer();
    return [];
  }
  return ((await response.json()) as FeedPage).items.map(({ id }) => id);
}

async function productsAdded(dataSource: DataSource, feed: Feed): Promise<CheckResult> {
  try {
    const first = await getPage(feed.apiUrl, `limit=${PAGE_SIZE}`);
    const shown = first.items.map(({ id }) => id);
    await addTemporaryProducts(dataSource, 5);
    return continuation(
      'Products added between two pages cause no repeats',
      'Five products appeared after the first page',
      {
        first: shown,
        second: await secondPage(feed, first),
        expected: feed.expected.slice(PAGE_SIZE, 2 * PAGE_SIZE),
      },
      'A page number counts from the start of the feed, and the start has moved. What could a page start from instead?',
    );
  } finally {
    await removeTemporaryProducts(dataSource);
  }
}

async function productsDeleted(dataSource: DataSource, feed: Feed): Promise<CheckResult> {
  try {
    await addTemporaryProducts(dataSource, PAGE_SIZE + 5);
    const order = await feedOrder(dataSource, 2 * PAGE_SIZE);
    const first = await getPage(feed.apiUrl, `limit=${PAGE_SIZE}`);
    const shown = first.items.map(({ id }) => id);
    // The last product of the page is among them: a cursor must survive its own product.
    await dataSource.query(
      'DELETE FROM products WHERE id = ANY($1::bigint[]) AND description = $2',
      [shown.slice(-3), TEMPORARY_PRODUCT],
    );
    return continuation(
      'Products deleted between two pages cause no gaps',
      'Three products of the first page were deleted, the last one among them',
      { first: shown, second: await secondPage(feed, first), expected: order.slice(PAGE_SIZE) },
      'After the deletion everything below moves up. The next page must not depend on how many products are above it, nor on whether the last seen product still exists.',
    );
  } finally {
    await removeTemporaryProducts(dataSource);
  }
}

function continuation(
  title: string,
  event: string,
  { first, second, expected }: { first: number[]; second: number[]; expected: number[] },
  hint: string,
): CheckResult {
  const passed = sameIds(second, expected);
  const repeated = second.filter((id) => first.includes(id)).length;
  const skipped = expected.filter((id) => !second.includes(id)).length;
  return {
    title,
    passed,
    detail: passed
      ? `${event}. The second page continued where the first one ended.`
      : `${event}. The second page has ${second.length} products: ${repeated} were already on the first page, ${skipped} of those that should be there are missing.`,
    hint,
  };
}

const sameIds = (actual: number[], expected: number[]): boolean =>
  actual.length === expected.length && actual.every((id, index) => id === expected[index]);

async function addTemporaryProducts(dataSource: DataSource, count: number): Promise<void> {
  await dataSource.query(
    `INSERT INTO products (name, description, price_cents, stock)
     SELECT 'Temporary ' || n, $1, 1000, 1 FROM generate_series(1, $2::integer) AS n`,
    [TEMPORARY_PRODUCT, count],
  );
}

async function removeTemporaryProducts(dataSource: DataSource): Promise<void> {
  await dataSource.query('DELETE FROM products WHERE description = $1', [TEMPORARY_PRODUCT]);
}

async function invalidCursors({ apiUrl }: Feed, sample?: Cursor): Promise<CheckResult> {
  const encode = (text: string): string => Buffer.from(text).toString('base64url');
  const queries = [
    'garbage',
    'x'.repeat(2000),
    '\0',
    ...['garbage', '{}', '[]', 'null', '{"createdAt":{},"id":[]}', '\0'].map(encode),
    ...(sample ? damagedCursors(sample) : []),
  ].map((cursor) => cursorQuery(cursor, PAGE_SIZE));
  if (sample)
    queries.push(
      `${cursorQuery(sample.cursor, PAGE_SIZE)}&cursor=${encodeURIComponent(sample.cursor)}`,
    );

  const wrong: string[] = [];
  for (const query of queries) {
    const response = await fetchProducts(apiUrl, query);
    await response.arrayBuffer();
    if (response.status !== 400) {
      wrong.push(
        `${response.status} for ?${query.length > 150 ? `${query.slice(0, 150)}…` : query}`,
      );
    }
  }
  return {
    title: 'An invalid cursor gives 400',
    passed: wrong.length === 0,
    detail:
      wrong.length > 0
        ? `Wrong answers: ${wrong.length} of ${queries.length}, for example ${wrong[0]}.`
        : sample
          ? `All ${queries.length} invalid cursors were refused.`
          : 'The API has no cursors yet and refuses the unknown parameter.',
    hint: 'A cursor comes from outside like any other parameter. Check the type and the range of everything in it before it gets to SQL.',
  };
}

/** Puts impossible values into a real cursor, if its content is readable. */
function damagedCursors({ cursor, lastId }: Cursor): string[] {
  const id = new RegExp(`(?<!\\d)${lastId}(?!\\d)`);
  const date = /\d{4}-\d{2}-\d{2}(?=[T ])/;
  const epoch = /(?<!\d)\d{12,}(?!\d)/;
  for (const encoding of ['base64url', 'base64', 'utf8'] as const) {
    const bytes = Buffer.from(cursor, encoding);
    if (bytes.toString(encoding) !== cursor) continue;
    const text = bytes.toString('utf8');
    const damaged = [
      text.replace(id, '99999999999999999999'),
      text.replace(id, 'abc'),
      text.replace(date, '2026-02-30'),
      text.replace(date, '2026-13-01'),
      text.replace(epoch, '99999999999999999999'),
    ].filter((changed) => changed !== text);
    if (damaged.length > 0) return damaged.map((item) => Buffer.from(item).toString(encoding));
  }
  return [];
}
