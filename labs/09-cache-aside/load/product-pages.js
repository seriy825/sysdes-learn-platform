import { check } from 'k6';
import exec from 'k6/execution';
import http from 'k6/http';

const BASE_URL = __ENV.BASE_URL;
// Low product ids are the popular ones in the seed.
const POPULAR_PRODUCTS = 1000;

export const options = {
  scenarios: {
    product_pages: {
      executor: 'constant-vus',
      vus: Number(__ENV.VUS),
      duration: __ENV.DURATION,
      gracefulStop: '30s',
    },
  },
  summaryTrendStats: ['med', 'p(95)', 'max'],
  thresholds: { checks: ['rate>0.99'] },
};

// Zipf with exponent 1: product n is viewed 1/n times as often as product 1.
const cumulative = [];
for (let id = 1, sum = 0; id <= POPULAR_PRODUCTS; id++) cumulative.push((sum += 1 / id));

function popularProduct() {
  const point = Math.random() * cumulative[POPULAR_PRODUCTS - 1];
  let low = 0;
  let high = POPULAR_PRODUCTS - 1;
  while (low < high) {
    const middle = (low + high) >> 1;
    if (cumulative[middle] > point) high = middle;
    else low = middle + 1;
  }
  return low + 1;
}

export function setup() {
  if (http.get(`${BASE_URL}/api/health`).status !== 200) {
    exec.test.abort('The API does not respond. Run make up.');
  }
}

export default function () {
  const response = http.get(http.url`${BASE_URL}/api/products/${popularProduct()}`);
  check(response, { 'GET /api/products/:id': ({ status }) => status === 200 });
}

export function handleSummary({ metrics }) {
  const { med, max, 'p(95)': p95 } = metrics.http_req_duration.values;
  const { count, rate } = metrics.http_reqs.values;
  const passed = metrics.checks.values.rate;
  const stdout = [
    `\nGET /api/products/:id, ${POPULAR_PRODUCTS} popular products, Zipf`,
    `  p50 ${med.toFixed(1)} ms, p95 ${p95.toFixed(1)} ms, max ${max.toFixed(1)} ms`,
    `  ${rate.toFixed(0)} requests per second, ${count} in total. Expected responses: ${(passed * 100).toFixed(2)}%.\n`,
  ].join('\n');
  return { stdout };
}
