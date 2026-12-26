// The rush: every virtual user sends the next request as soon as the previous one is answered.
import { check } from 'k6';
import exec from 'k6/execution';
import http from 'k6/http';
import { Counter, Trend } from 'k6/metrics';

const BASE_URL = __ENV.BASE_URL;
const USERS = Number(__ENV.USERS);
// Users 1, 2 and 3 are the demo users of the web app. The load reads their orders but adds none.
const DEMO_USERS = 3;

export const options = {
  scenarios: {
    rush: {
      executor: 'constant-vus',
      vus: Number(__ENV.VUS),
      duration: __ENV.DURATION,
      gracefulStop: '30s',
    },
  },
  summaryTrendStats: ['med', 'p(95)', 'max', 'count'],
  thresholds: { checks: ['rate>0.99'] },
};

const ENDPOINTS = {
  products: 'GET  /api/products',
  product: 'GET  /api/products/:id',
  me: 'GET  /api/users/me',
  orders: 'GET  /api/users/orders',
  createOrder: 'POST /api/orders',
};
const forEachEndpoint = (create) =>
  Object.fromEntries(Object.keys(ENDPOINTS).map((key) => [key, create(key)]));
const latency = forEachEndpoint((key) => new Trend(`latency_${key}`, true));
const errors = forEachEndpoint((key) => new Counter(`errors_${key}`));
const statuses = {
  500: new Counter('status_500'),
  503: new Counter('status_503'),
  other: new Counter('status_other'),
};

const randomInt = (max) => 1 + Math.floor(Math.random() * max);

function record(key, response, expected = [200]) {
  const passed = check(response, { [ENDPOINTS[key]]: ({ status }) => expected.includes(status) });
  latency[key].add(response.timings.duration);
  errors[key].add(passed ? 0 : 1);
  if (!passed) (statuses[response.status] ?? statuses.other).add(1);
}

export function setup() {
  if (http.get(`${BASE_URL}/api/health`).status !== 200) {
    exec.test.abort('The API does not respond. Run make up.');
  }
}

export default function () {
  const productId = randomInt(1000);
  const headers = { 'X-User-Id': String(DEMO_USERS + randomInt(USERS - DEMO_USERS)) };
  const dice = Math.random();

  if (dice < 0.35) {
    record('products', http.get(`${BASE_URL}/api/products?page=${randomInt(20)}`));
  } else if (dice < 0.6) {
    record('product', http.get(http.url`${BASE_URL}/api/products/${productId}`));
  } else if (dice < 0.7) {
    record('me', http.get(`${BASE_URL}/api/users/me`, { headers }));
  } else if (dice < 0.95) {
    record('orders', http.get(`${BASE_URL}/api/users/orders`, { headers }));
  } else {
    const response = http.post(
      `${BASE_URL}/api/orders`,
      JSON.stringify({ items: [{ productId, quantity: 1 }] }),
      { headers: { ...headers, 'Content-Type': 'application/json' } },
    );
    // 409: the product is sold out, which is a correct answer.
    record('createOrder', response, [201, 409]);
  }
}

export function handleSummary({ metrics }) {
  const cell = (value, width) => String(value).padStart(width);
  const count = (name) => metrics[name]?.values.count ?? 0;
  const lines = [
    `\n${'Request'.padEnd(26)}${cell('count', 8)}${cell('errors', 8)}${cell('p50, ms', 10)}${cell('p95, ms', 10)}${cell('max, ms', 10)}`,
  ];
  for (const [key, title] of Object.entries(ENDPOINTS)) {
    const values = metrics[`latency_${key}`]?.values;
    if (!values) continue;
    const ms = [values.med, values['p(95)'], values.max].map((value) => cell(value.toFixed(1), 10));
    lines.push(
      `${title.padEnd(26)}${cell(values.count, 8)}${cell(count(`errors_${key}`), 8)}${ms.join('')}`,
    );
  }
  const { rate, count: total } = metrics.http_reqs.values;
  lines.push(
    `\nTotal requests: ${total}, ${rate.toFixed(1)} per second.` +
      ` Expected responses: ${(metrics.checks.values.rate * 100).toFixed(2)}%.`,
    `Errors by status: 500: ${count('status_500')}, 503: ${count('status_503')}, other: ${count('status_other')}.\n`,
  );
  return { stdout: lines.join('\n') };
}
