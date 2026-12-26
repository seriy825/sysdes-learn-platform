import { check, sleep } from 'k6';
import exec from 'k6/execution';
import http from 'k6/http';
import { Trend } from 'k6/metrics';

const BASE_URL = __ENV.BASE_URL;
const PRODUCTS_URL = `${BASE_URL}/api/products`;
const DEEP_PAGES = 100;
const WALK_PAGE_SIZE = 100;
const WALK_BUDGET_MS = 90_000;

export const options = {
  scenarios: {
    catalog: {
      executor: 'constant-vus',
      vus: Number(__ENV.VUS),
      duration: __ENV.DURATION,
      gracefulStop: '30s',
    },
  },
  setupTimeout: '120s',
  summaryTrendStats: ['med', 'p(95)', 'max', 'count'],
  thresholds: { checks: ['rate>0.99'] },
};

const REQUESTS = { first: 'First page', deep: 'Deep pages' };
const trends = Object.fromEntries(
  Object.keys(REQUESTS).map((key) => [key, new Trend(`latency_${key}`, true)]),
);

const pickRandom = (values) => values[Math.floor(Math.random() * values.length)];

/** Finds addresses of deep pages. With cursors the only way there is to walk through the feed. */
export function setup() {
  const response = http.get(PRODUCTS_URL);
  if (response.status !== 200) exec.test.abort('The API does not respond. Run make up.');
  const first = response.json();
  if (first.items.length === 0) exec.test.abort('The database is empty. Run make seed.');

  if (first.nextCursor === undefined) {
    let last = first.total && Math.ceil(first.total / first.items.length);
    // Without a total, look for a page that is empty and halve the distance to it.
    if (!last) last = findLastPage();
    const pages = Array.from({ length: DEEP_PAGES }, (_, index) =>
      Math.max(2, Math.ceil((last * (index + 1)) / DEEP_PAGES)),
    );
    return { deep: pages.map((page) => `${PRODUCTS_URL}?page=${page}`), reached: null };
  }

  console.log('The API returns cursors. Walking through the feed to collect them...');
  const cursors = [];
  const deadline = Date.now() + WALK_BUDGET_MS;
  let cursor = first.nextCursor;
  while (cursor && Date.now() < deadline) {
    cursors.push(cursor);
    const page = http.get(
      `${PRODUCTS_URL}?limit=${WALK_PAGE_SIZE}&cursor=${encodeURIComponent(cursor)}`,
    );
    if (page.status !== 200) exec.test.abort(`The API answered ${page.status} to its own cursor.`);
    cursor = page.json('nextCursor');
  }
  if (cursors.length === 0) exec.test.abort('The feed has only one page.');
  const deep = Array.from({ length: DEEP_PAGES }, (_, index) => {
    const chosen = cursors[Math.ceil((cursors.length * (index + 1)) / DEEP_PAGES) - 1];
    return `${PRODUCTS_URL}?cursor=${encodeURIComponent(chosen)}`;
  });
  return { deep, reached: cursors.length * WALK_PAGE_SIZE };
}

function findLastPage() {
  const isEmpty = (page) => http.get(`${PRODUCTS_URL}?page=${page}`).json('items').length === 0;
  let filled = 1;
  let empty = 2;
  while (!isEmpty(empty)) {
    filled = empty;
    empty *= 2;
  }
  while (empty - filled > 1) {
    const middle = Math.floor((filled + empty) / 2);
    if (isEmpty(middle)) empty = middle;
    else filled = middle;
  }
  return filled;
}

export default function ({ deep }) {
  const key = Math.random() < 0.5 ? 'first' : 'deep';
  const response = http.get(key === 'first' ? PRODUCTS_URL : pickRandom(deep));
  trends[key].add(response.timings.duration);
  check(response, { [REQUESTS[key]]: ({ status }) => status === 200 });
  sleep(0.2 + Math.random() * 0.3);
}

export function handleSummary({ metrics }) {
  const cell = (value, width) => String(value).padStart(width);
  const lines = [
    `\n${'Request'.padEnd(20)}${cell('count', 8)}${cell('p50, ms', 10)}${cell('p95, ms', 10)}${cell('max, ms', 10)}`,
  ];
  for (const [key, title] of Object.entries(REQUESTS)) {
    const values = metrics[`latency_${key}`]?.values;
    if (!values) continue;
    const ms = [values.med, values['p(95)'], values.max].map((value) => cell(value.toFixed(1), 10));
    lines.push(`${title.padEnd(20)}${cell(values.count, 8)}${ms.join('')}`);
  }
  const passed = metrics.checks?.values.rate ?? 0;
  lines.push(`\nExpected responses: ${(passed * 100).toFixed(2)}%.\n`);
  return { stdout: lines.join('\n') };
}
