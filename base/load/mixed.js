import { check, sleep } from 'k6';
import exec from 'k6/execution';
import http from 'k6/http';
import { Trend } from 'k6/metrics';

const BASE_URL = __ENV.BASE_URL;
const USERS = Number(__ENV.USERS);
const HEAVY_USER = 1;
// Users 1, 2 and 3 are the demo users of the web app. The load reads their orders but adds none.
const DEMO_USERS = 3;

export const options = {
  scenarios: {
    mixed: {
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
  ordersHeavy: 'GET  /api/users/orders (user 1)',
  createOrder: 'POST /api/orders',
};
const trends = Object.fromEntries(
  Object.keys(ENDPOINTS).map((key) => [key, new Trend(`latency_${key}`, true)]),
);

const randomInt = (max) => 1 + Math.floor(Math.random() * max);

function record(key, response, expected) {
  trends[key].add(response.timings.duration);
  check(response, { [ENDPOINTS[key]]: ({ status }) => expected.includes(status) });
}

function getOrders(key, userId) {
  const response = http.get(`${BASE_URL}/api/users/orders`, {
    headers: { 'X-User-Id': String(userId) },
  });
  record(key, response, [200]);
}

export function setup() {
  if (http.get(`${BASE_URL}/api/health`).status !== 200) {
    exec.test.abort('API не отвечает. Запустите приложение: make up.');
  }
}

export default function () {
  const userId = randomInt(USERS);
  const productId = randomInt(1000);
  const dice = Math.random();

  if (dice < 0.35) {
    record('products', http.get(`${BASE_URL}/api/products?page=${randomInt(20)}`), [200]);
  } else if (dice < 0.6) {
    const url = http.url`${BASE_URL}/api/products/${productId}`;
    record('product', http.get(url), [200]);
  } else if (dice < 0.7) {
    const headers = { 'X-User-Id': String(userId) };
    record('me', http.get(`${BASE_URL}/api/users/me`, { headers }), [200]);
  } else if (dice < 0.9) {
    getOrders('orders', userId);
  } else if (dice < 0.95) {
    getOrders('ordersHeavy', HEAVY_USER);
  } else {
    const buyerId = DEMO_USERS + randomInt(USERS - DEMO_USERS);
    const response = http.post(
      `${BASE_URL}/api/orders`,
      JSON.stringify({ items: [{ productId, quantity: 1 }] }),
      {
        headers: { 'X-User-Id': String(buyerId), 'Content-Type': 'application/json' },
        responseCallback: http.expectedStatuses(201, 409),
      },
    );
    record('createOrder', response, [201, 409]);
  }
  sleep(0.2 + Math.random() * 0.3);
}

export function handleSummary({ metrics }) {
  const cell = (value, width) => String(value).padStart(width);
  const lines = [
    `\n${'Запрос'.padEnd(34)}${cell('кол-во', 8)}${cell('p50, мс', 10)}${cell('p95, мс', 10)}${cell('max, мс', 10)}`,
  ];
  for (const [key, title] of Object.entries(ENDPOINTS)) {
    const values = metrics[`latency_${key}`]?.values;
    if (!values) continue;
    const ms = [values.med, values['p(95)'], values.max].map((value) => cell(value.toFixed(1), 10));
    lines.push(`${title.padEnd(34)}${cell(values.count, 8)}${ms.join('')}`);
  }
  const { rate, count } = metrics.http_reqs.values;
  const passed = metrics.checks.values.rate;
  lines.push(
    `\nВсего запросов: ${count}, ${rate.toFixed(1)} в секунду. Ожидаемых ответов: ${(passed * 100).toFixed(2)}%.\n`,
  );
  return { stdout: lines.join('\n') };
}
