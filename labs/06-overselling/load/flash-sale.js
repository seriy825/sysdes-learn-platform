import exec from 'k6/execution';
import http from 'k6/http';
import { Counter, Gauge, Trend } from 'k6/metrics';

const BASE_URL = __ENV.BASE_URL;
const ORDERS = 500;
const STOCK = 100;
// db/seed.sql puts this many products on sale.
const PRODUCTS_ON_SALE = 20;
// Users 1, 2 and 3 are the demo users of the web app, their orders stay as they are.
const FIRST_BUYER = 4;

export const options = {
  scenarios: {
    sale: { executor: 'per-vu-iterations', vus: ORDERS, iterations: 1, maxDuration: '2m' },
  },
  setupTimeout: '30s',
  summaryTrendStats: ['min', 'med', 'p(95)', 'max'],
};

const accepted = new Counter('orders_accepted');
const refused = new Counter('orders_refused');
const other = new Counter('orders_other');
const latency = new Trend('order_latency', true);
const startedAt = new Trend('order_started_at');
const finishedAt = new Trend('order_finished_at');
const stockAfter = new Gauge('stock_after');

export function setup() {
  const response = http.get(`${BASE_URL}/api/products?limit=${PRODUCTS_ON_SALE}`);
  if (response.status !== 200) exec.test.abort('The API does not respond. Run make up.');

  const product = response.json('items').find(({ stock }) => stock === STOCK);
  if (!product) {
    exec.test.abort(
      `None of the first ${PRODUCTS_ON_SALE} products has exactly ${STOCK} pieces left. Run make reset.`,
    );
  }
  return { id: product.id, name: product.name };
}

export default function (product) {
  startedAt.add(Date.now());
  const response = http.post(
    `${BASE_URL}/api/orders`,
    JSON.stringify({ items: [{ productId: product.id, quantity: 1 }] }),
    {
      headers: {
        'X-User-Id': String(FIRST_BUYER + exec.scenario.iterationInTest),
        'Content-Type': 'application/json',
      },
    },
  );
  finishedAt.add(Date.now());
  latency.add(response.timings.duration);
  if (response.status === 201) accepted.add(1);
  else if (response.status === 409) refused.add(1);
  else other.add(1);
}

export function teardown(product) {
  stockAfter.add(http.get(`${BASE_URL}/api/products/${product.id}`).json('stock'));
}

export function handleSummary({ metrics, setup_data: product }) {
  if (!product) return {};
  const count = (name) => metrics[name]?.values.count ?? 0;
  const sold = count('orders_accepted');
  const seconds =
    (metrics.order_finished_at.values.max - metrics.order_started_at.values.min) / 1000;
  const rows = [
    ['Stock before', STOCK],
    ['Orders accepted (201)', sold],
    ['Orders refused (409)', count('orders_refused')],
    ['Other answers', count('orders_other')],
    ['Stock after', metrics.stock_after.values.value],
    ['Units oversold', Math.max(0, sold - STOCK)],
    ['Time of all orders, s', seconds.toFixed(2)],
    ['p95 of one order, ms', metrics.order_latency.values['p(95)'].toFixed(0)],
  ];
  const lines = rows.map(([title, value]) => `${title.padEnd(24)}${String(value).padStart(8)}`);
  return {
    stdout: `\n${ORDERS} parallel orders, 1 piece each, product ${product.id} (${product.name})\n\n${lines.join('\n')}\n\n`,
  };
}
