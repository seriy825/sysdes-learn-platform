import { sleep } from 'k6';
import exec from 'k6/execution';
import http from 'k6/http';
import { Counter, Trend } from 'k6/metrics';

const { BASE_URL, LOSSY_URL } = __ENV;
const USERS = Number(__ENV.USERS);
// Users 1, 2 and 3 are the demo users of the web app. The load buys nothing for them.
const DEMO_USERS = 3;
const PURCHASES = 1000;
// A copy of the API that dies with an open connection never answers. The default is 60 seconds.
const TIMEOUT = '10s';
// When a copy dies, Toxiproxy can hang for about 130 seconds while it connects to the dead address.
// No purchase gets through until then. 20 attempts of 10 seconds last clearly longer than that.
const MAX_ATTEMPTS = 20;

export const options = {
  scenarios: {
    purchases: {
      executor: 'shared-iterations',
      vus: Number(__ENV.VUS),
      iterations: PURCHASES,
      maxDuration: '5m',
    },
  },
  // The proxy decides for every connection whether its answer gets lost.
  noConnectionReuse: true,
  // Forget a copy of the API that is gone, instead of asking its address for minutes.
  dns: { ttl: '1s' },
  // A lost answer is an exception instead of a line in the log.
  throw: true,
  summaryTrendStats: ['p(95)'],
  // Both fail only if the run itself is broken. Duplicates are the result, not a reason to fail.
  thresholds: {
    purchases: [`count==${PURCHASES}`],
    without_order: ['count==0'],
  },
};

const purchases = new Counter('purchases');
const attempts = new Counter('attempts');
const lostAnswers = new Counter('lost_answers');
const createdOrders = new Counter('created_orders');
const withoutOrder = new Counter('without_order');
const duplicates = new Counter('duplicates');
const postDuration = new Trend('post_duration', true);

const randomInt = (max) => 1 + Math.floor(Math.random() * max);

export function setup() {
  if (http.get(`${BASE_URL}/api/health`).status !== 200) {
    exec.test.abort('The API does not respond. Run make up.');
  }
  // Every run starts with another user, so that repeated runs do not pile up on the same ones.
  return { runId: `${Date.now()}`, firstUser: randomInt(USERS) };
}

export default function ({ runId, firstUser }) {
  const iteration = exec.scenario.iterationInTest;
  const userId = DEMO_USERS + 1 + ((firstUser + iteration) % (USERS - DEMO_USERS));

  // Compares the ids themselves: orders placed at the same time can have them in any order.
  const before = new Set(listOrders(userId, 100).map(({ id }) => id));
  buy(userId, `load-${runId}-${iteration}`);
  const created = listOrders(userId, 100).filter(({ id }) => !before.has(id)).length;

  createdOrders.add(created);
  if (created === 0) withoutOrder.add(1);
  duplicates.add(Math.max(0, created - 1));
  purchases.add(1);
}

/** One purchase: the same key and the same body until there is a definite answer. */
function buy(userId, key) {
  const body = JSON.stringify({ items: [{ productId: randomInt(1000), quantity: 1 }] });
  const headers = {
    'X-User-Id': String(userId),
    'Content-Type': 'application/json',
    'Idempotency-Key': key,
  };
  for (let attempt = 1; attempt <= MAX_ATTEMPTS; attempt += 1) {
    const response = post(body, headers);
    if (response && !isOutcomeUnknown(response)) return;
    pause();
  }
}

function post(body, headers) {
  attempts.add(1);
  const params = { headers, timeout: TIMEOUT };
  const response = send(() => http.post(`${LOSSY_URL}/api/orders`, body, params));
  if (response) postDuration.add(response.timings.duration);
  else lostAnswers.add(1);
  return response;
}

/** Returns null when no answer comes. */
function send(request) {
  try {
    return request();
  } catch {
    return null;
  }
}

function isOutcomeUnknown(response) {
  if (response.status === 409) return response.json('code') !== 'OUT_OF_STOCK';
  return response.status >= 500;
}

/** Newest first, straight from the API and not through the lossy network. */
function listOrders(userId, limit) {
  const url = `${BASE_URL}/api/users/orders?limit=${limit}`;
  const headers = { 'X-User-Id': String(userId) };
  for (let attempt = 1; attempt <= MAX_ATTEMPTS; attempt += 1) {
    const response = send(() => http.get(url, { headers, timeout: TIMEOUT }));
    if (response?.status === 200) return response.json('items');
    pause();
  }
  throw new Error(`The orders of user ${userId} could not be read.`);
}

/** Random, so that many clients do not come back all at once. */
function pause() {
  sleep(0.1 + Math.random() * 0.2);
}

export function handleSummary({ metrics }) {
  const count = (name) => metrics[name]?.values.count ?? 0;
  const p95 = metrics.post_duration?.values['p(95)'];
  const rows = [
    ['Purchases', count('purchases')],
    ['Attempts (POST /api/orders)', count('attempts')],
    ['Lost answers', count('lost_answers')],
    ['Orders created', count('created_orders')],
    ['Purchases without an order', count('without_order')],
    ['DUPLICATE ORDERS', count('duplicates')],
    ['p95 of POST /api/orders, ms', p95 === undefined ? '-' : p95.toFixed(1)],
  ];
  const lines = rows.map(([title, value]) => `${title.padEnd(34)}${String(value).padStart(8)}`);
  return { stdout: `\n${lines.join('\n')}\n\n` };
}
