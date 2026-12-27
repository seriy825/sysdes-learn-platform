import exec from 'k6/execution';
import http from 'k6/http';
import { Counter, Rate } from 'k6/metrics';

const BASE_URL = __ENV.BASE_URL;
const USERS = Number(__ENV.USERS);
const PRODUCTS = 1000;
// Users 1, 2 and 3 are the demo users of the web app.
const DEMO_USERS = 3;

export const options = {
  scenarios: {
    visits: {
      executor: 'constant-vus',
      vus: Number(__ENV.VUS),
      duration: __ENV.DURATION,
      gracefulStop: '30s',
    },
  },
  summaryTrendStats: ['med', 'p(95)', 'max'],
};

const unauthorized = new Rate('unauthorized');
const otherErrors = new Counter('other_errors');

const randomInt = (max) => 1 + Math.floor(Math.random() * max);

function record(response, expected) {
  if (response.status !== expected && response.status !== 401) otherErrors.add(1);
}

// These need the session, so a 401 is unexpected.
function getAsUser(path) {
  const response = http.get(`${BASE_URL}/api/users/${path}`);
  unauthorized.add(response.status === 401);
  record(response, 200);
}

function getPublic(path) {
  record(http.get(`${BASE_URL}/api/${path}`), 200);
}

export function setup() {
  if (http.get(`${BASE_URL}/api/health`).status !== 200) {
    exec.test.abort('The API does not respond. Run make up.');
  }
}

// One visit of one customer without pauses. k6 keeps the cookies until the end of the iteration.
export default function () {
  const userId = DEMO_USERS + randomInt(USERS - DEMO_USERS);
  record(
    http.post(`${BASE_URL}/api/auth/login`, JSON.stringify({ userId }), {
      headers: { 'Content-Type': 'application/json' },
    }),
    200,
  );
  getAsUser('me');
  getPublic(`products?page=${randomInt(20)}`);
  getPublic(`products/${randomInt(PRODUCTS)}`);
  getAsUser('me');
  getAsUser('orders');
  getPublic(`products?page=${randomInt(20)}`);
  getPublic(`products/${randomInt(PRODUCTS)}`);
  getAsUser('me');
  getAsUser('orders');
  getAsUser('orders?limit=5');
  record(http.post(`${BASE_URL}/api/auth/logout`), 204);
}

export function handleSummary({ metrics }) {
  const duration = metrics.http_req_duration.values;
  const asUser = metrics.unauthorized?.values ?? { rate: 0, passes: 0, fails: 0 };
  return {
    stdout: [
      `\nRequests per second: ${metrics.http_reqs.values.rate.toFixed(0)}`,
      `Response time: p50 ${duration.med.toFixed(1)} ms, p95 ${duration['p(95)'].toFixed(1)} ms, max ${duration.max.toFixed(0)} ms`,
      `Unexpected 401: ${(asUser.rate * 100).toFixed(1)}% (${asUser.passes} of ${asUser.passes + asUser.fails} requests of signed-in users)`,
      `Other errors: ${metrics.other_errors?.values.count ?? 0}\n`,
    ].join('\n'),
  };
}
