import { randomBytes } from 'node:crypto';
import { resolve4 } from 'node:dns/promises';
import { isDeepStrictEqual } from 'node:util';
import { User } from '../users/user.entity.js';
import { runLoad } from './lib/load-test.js';
import type { CheckReport, CheckResult } from './lib/report.js';
import {
  asJson,
  type CheckContext,
  checkOrderCreation,
  expectedOrders,
  findDifference,
  send,
  type Session,
  signIn,
} from './lib/shop.js';

const MIN_REPLICAS = 3;
const REQUESTS_OF_ONE_CLIENT = 60;
const P95_THRESHOLD_MS = 300;
const LOAD = { concurrency: 10, seconds: 5 };
const LOAD_USERS = 20;
/** The demo users belong to the web app, so the check never signs in as one of them. */
const DEMO_USERS = 3;
const AVATAR = '/users/me/avatar';

type Outcome = Pick<CheckResult, 'passed' | 'detail'>;

export async function runChecks(context: CheckContext): Promise<CheckReport> {
  const { dataSource, apiUrl } = context;
  const userIds = (
    await dataSource.manager.find(User, { select: { id: true }, order: { id: 'DESC' }, take: 50 })
  ).map((user) => user.id);
  if (userIds.length < 50 || (userIds.at(-1) ?? 0) <= DEMO_USERS) {
    throw new Error('The database is empty. Run make seed.');
  }
  const replicas = await findReplicas();
  const [first] = replicas;
  if (!first) throw new Error('No API replica answers. Run make up.');

  const sessions: Session[] = [];
  const open = async (origin: string, userId: number) => {
    const session = await signIn(origin, userId);
    sessions.push(session);
    return session;
  };
  const sessionOnFirst = () => open(first, userIds[0] ?? 0);

  try {
    console.log(`Replicas found: ${replicas.length}. Checking sessions and photos...`);
    const results = [
      {
        title: `At least ${MIN_REPLICAS} API replicas answer`,
        passed: replicas.length >= MIN_REPLICAS,
        detail: `Replicas that answer: ${replicas.length}.`,
        hint: 'Look at make ps. The number of replicas is API_REPLICAS in .env, the default is 3.',
      },
      await attempt(
        'The load balancer spreads the requests of one client over all replicas',
        'Look at the "upstream" field in docker compose logs lb. A customer who depends on one replica loses it together with everything that only this replica knows.',
        async () => reachesAll(await open(apiUrl, userIds[1] ?? 0), replicas),
      ),
      await attempt(
        'Every replica answers with the complete data of the signed-in user',
        'The pages of the shop need every field that the API returned at the start of the lesson. Send the request with curl and compare the answers.',
        async () => {
          const customer = await findCustomer(context, userIds);
          const own = await Promise.all(replicas.map((replica) => open(replica, customer.user.id)));
          return dataIsComplete(own, customer);
        },
      ),
    ];

    results.push(
      await attempt(
        'A session created on one replica works on every other one',
        'Sign in and send the same cookie to each replica. What does a replica need to know to recognise it, and where does it look?',
        async () => worksEverywhere(await sessionOnFirst(), replicas, apiUrl),
      ),
      await attempt(
        'Sign-out ends one session on every replica, and only this one',
        'A copy of the old cookie must stop working, while the other devices of the customer stay signed in. How does a replica find out that exactly this session has ended?',
        async () => {
          const older = await sessionOnFirst();
          const ended = await sessionOnFirst();
          const newer = await sessionOnFirst();
          return endsEverywhere(ended, [older, newer], replicas, apiUrl);
        },
      ),
      await attempt(
        'A photo uploaded through one replica is the same on every one',
        'Compare GET /api/users/me/avatar on different replicas. Where does each of them read the photo from?',
        async () => {
          const userId = await findUserWithoutPhoto(userIds.slice(LOAD_USERS), replicas, open);
          const own = await Promise.all(replicas.map((replica) => open(replica, userId)));
          return photoIsShared(own);
        },
      ),
    );

    console.log(`Applying load: ${LOAD.concurrency} parallel requests, ${LOAD.seconds} s...`);
    results.push(
      await attempt(
        'Orders of signed-in users load fast and without errors through the load balancer',
        'If there are 401 answers, first make a session work on every replica. For other errors look at docker compose logs api, for the time at docker stats.',
        async () => {
          const customers = await Promise.all(
            userIds.slice(0, LOAD_USERS).map((userId) => open(apiUrl, userId)),
          );
          return ordersUnderLoad(customers);
        },
      ),
    );

    console.log('Checking that an order can be created...\n');
    const creation = await sessionOnFirst()
      .then((session) => checkOrderCreation(context, session))
      .catch((error: unknown): CheckResult => ({
        title: 'Creating an order works',
        passed: false,
        detail: messageOf(error),
        hint: 'Look at docker compose logs api.',
      }));
    return { results: [...results, creation] };
  } finally {
    // Any replica may hold the session, so each of them is asked to end it.
    for (const session of sessions) {
      for (const replica of replicas) {
        await send(session, '/auth/logout', { method: 'POST' }, replica).catch(() => null);
      }
    }
  }
}

/** Docker DNS returns the address of every replica. */
async function findReplicas(): Promise<string[]> {
  const addresses = await resolve4('api').catch(() => []);
  const answering = await Promise.all(
    addresses.toSorted().map(async (address) => {
      const origin = `http://${address}:3000`;
      const options = { signal: AbortSignal.timeout(5000) };
      const response = await fetch(`${origin}/api/health`, options).catch(() => null);
      return response?.ok ? [origin] : [];
    }),
  );
  return answering.flat();
}

async function attempt(
  title: string,
  hint: string,
  check: () => Promise<Outcome>,
): Promise<CheckResult> {
  try {
    return { title, hint, ...(await check()) };
  } catch (error) {
    return { title, hint, passed: false, detail: messageOf(error) };
  }
}

async function statusOf(...request: Parameters<typeof send>): Promise<number> {
  const response = await send(...request);
  await response.arrayBuffer();
  return response.status;
}

async function reachesAll(client: Session, replicas: string[]): Promise<Outcome> {
  const before = await Promise.all(replicas.map(countRequests));
  for (let sent = 0; sent < REQUESTS_OF_ONE_CLIENT; sent += 1) await statusOf(client, '/users/me');
  const after = await Promise.all(replicas.map(countRequests));
  const counts = after.map((count, index) => count - (before[index] ?? 0));
  return {
    // A visitor in the browser adds a few requests, so one or two do not count as "reached".
    passed: counts.every((count) => count >= 3),
    detail: `${REQUESTS_OF_ONE_CLIENT} requests of one client, received by the replicas: ${counts.join(', ')}.`,
  };
}

/** Requests to /api/users/me that a replica has answered, from its own metrics. */
async function countRequests(replica: string): Promise<number> {
  const response = await fetch(`${replica.replace(/:3000$/, ':9464')}/metrics`);
  const lines = (await response.text()).matchAll(
    /^http_request_duration_seconds_count\{[^}]*route="\/api\/users\/me"[^}]*\} (\d+)/gm,
  );
  return [...lines].reduce((sum, [, count]) => sum + Number(count), 0);
}

interface Customer {
  user: User;
  orders: Awaited<ReturnType<typeof expectedOrders>>;
}

/** The one with the most orders among the users that the check may take. */
async function findCustomer({ dataSource }: CheckContext, userIds: number[]): Promise<Customer> {
  const [row] = await dataSource.query<{ id: number }[]>(
    `SELECT user_id AS id FROM orders WHERE user_id = ANY($1)
     GROUP BY user_id ORDER BY count(*) DESC, user_id LIMIT 1`,
    [userIds],
  );
  if (!row) throw new Error('No user has orders. Create the data again: make reset.');
  const user = await dataSource.manager.findOneByOrFail(User, { id: row.id });
  return { user: asJson(user) as User, orders: await expectedOrders(dataSource, user.id, 20) };
}

async function dataIsComplete(own: Session[], { user, orders }: Customer): Promise<Outcome> {
  for (const [index, session] of own.entries()) {
    const answers: [string, unknown, unknown][] = [
      ['POST /api/auth/login', session.user, user],
      ['GET /api/users/me', await bodyOf(session, '/users/me'), user],
      ['GET /api/users/orders', await bodyOf(session, '/users/orders?limit=20'), { items: orders }],
    ];
    for (const [request, actual, expected] of answers) {
      const difference = findDifference(actual, expected, 'answer');
      if (difference) {
        return { passed: false, detail: `Replica ${index + 1}, ${request}: ${difference}.` };
      }
    }
  }
  return {
    passed: true,
    detail: `The sign-in, the user and "My orders" match the database. Orders compared with their items: ${orders.length}.`,
  };
}

async function bodyOf(session: Session, path: string): Promise<unknown> {
  const response = await send(session, path);
  if (!response.ok) throw new Error(`GET /api${path} returned ${response.status}.`);
  return response.json();
}

async function worksEverywhere(
  session: Session,
  replicas: string[],
  apiUrl: string,
): Promise<Outcome> {
  const expected = { ...(session.user as object), id: session.userId };
  const ask = async (origin: string) => {
    const response = await send(session, '/users/me', {}, origin);
    const user = (await response.json().catch(() => null)) as unknown;
    if (response.status !== 200) return String(response.status);
    return findDifference(user, expected, '') ? '200 with other data' : '200';
  };
  const onReplicas = await Promise.all(replicas.map(ask));
  const throughBalancer: string[] = [];
  while (throughBalancer.length < replicas.length) throughBalancer.push(await ask(apiUrl));
  return {
    passed: [...onReplicas, ...throughBalancer].every((answer) => answer === '200'),
    detail: `Signed in on replica 1. GET /api/users/me on the replicas: ${onReplicas.join(', ')}; through the load balancer: ${throughBalancer.join(', ')}.`,
  };
}

/** `others` are sessions of the same user, created on the same replica before and after this one. */
async function endsEverywhere(
  session: Session,
  others: Session[],
  replicas: string[],
  apiUrl: string,
): Promise<Outcome> {
  const ask = (asked: Session, origins = replicas) =>
    Promise.all(origins.map((origin) => statusOf(asked, '/users/me', {}, origin)));
  const askOthers = async () =>
    (await Promise.all(others.map((other) => ask(other)))).map((statuses) => statuses.join(', '));

  const before = await askOthers();
  const [first] = await ask(session);
  if (first !== 200 || !before.every((statuses) => statuses.startsWith('200'))) {
    const detail = `The same user signed in three times on replica 1, as on three devices. The sessions on the replicas: ${before[0]} (first), ${first} on replica 1 (second), ${before[1]} (third).`;
    return { passed: false, detail };
  }
  const logout = await statusOf(session, '/auth/logout', { method: 'POST' });
  const ended = await ask(session, [...replicas, apiUrl]);
  const after = await askOthers();
  return {
    passed:
      logout < 300 && ended.every((status) => status === 401) && isDeepStrictEqual(after, before),
    detail: `Signed out on replica 1 (code ${logout}). The old cookie on the replicas and through the load balancer: ${ended.join(', ')}. Other sessions of the user on the replicas: older ${before[0]} before, ${after[0]} after; newer ${before[1]} before, ${after[1]} after.`,
  };
}

/** The check removes the photo at the end, so it must not take a user who already has one. */
async function findUserWithoutPhoto(
  userIds: number[],
  replicas: string[],
  open: (origin: string, userId: number) => Promise<Session>,
): Promise<number> {
  for (const userId of userIds) {
    const statuses = await Promise.all(
      replicas.map(async (replica) => statusOf(await open(replica, userId), AVATAR)),
    );
    if (!statuses.includes(200)) return userId;
  }
  throw new Error('Every user that the check could take already has a photo.');
}

/** `own` holds one session of the same user per replica, so a problem with sign-in does not show here. */
async function photoIsShared(own: Session[]): Promise<Outcome> {
  const [first, last] = [own[0], own.at(-1)] as [Session, Session];
  const upload = (session: Session, image: Buffer<ArrayBuffer>) =>
    statusOf(session, AVATAR, {
      method: 'PUT',
      headers: { 'Content-Type': 'image/jpeg' },
      body: image,
    });
  const compare = async (image: Buffer) =>
    Promise.all(
      own.map(async (session) => {
        const response = await send(session, AVATAR);
        const body = Buffer.from(await response.arrayBuffer());
        if (response.status !== 200) return String(response.status);
        return body.equals(image) ? 'same' : 'different';
      }),
    );

  try {
    const steps: [string, string[], string][] = [];
    const [photo, replacement] = [randomJpeg(), randomJpeg()];
    const uploaded = await upload(first, photo);
    steps.push([`uploaded through replica 1 (code ${uploaded})`, await compare(photo), 'same']);
    const replaced = await upload(last, replacement);
    steps.push([
      `replaced through replica ${own.length} (code ${replaced})`,
      await compare(replacement),
      'same',
    ]);
    const removed = await statusOf(first, AVATAR, { method: 'DELETE' });
    steps.push([
      `removed through replica 1 (code ${removed})`,
      (await Promise.all(own.map((session) => statusOf(session, AVATAR)))).map(String),
      '404',
    ]);
    const failed = steps.find(([, seen, expected]) => seen.some((value) => value !== expected));
    return failed
      ? {
          passed: false,
          detail: `Photo ${failed[0]}. The replicas answer: ${failed[1].join(', ')}.`,
        }
      : {
          passed: true,
          detail:
            'Every replica served it byte for byte, also after a replacement, and none after the removal.',
        };
  } finally {
    for (const session of own) await statusOf(session, AVATAR, { method: 'DELETE' }).catch(() => 0);
  }
}

/** A real picture of one pixel with a random comment inside, 20 KB. */
function randomJpeg(): Buffer<ArrayBuffer> {
  const comment = randomBytes(20_000);
  const header = Buffer.from([0xff, 0xfe, 0, 0]);
  header.writeUInt16BE(comment.length + 2, 2);
  return Buffer.concat([ONE_PIXEL.subarray(0, 2), header, comment, ONE_PIXEL.subarray(2)]);
}

async function ordersUnderLoad(customers: Session[]): Promise<Outcome> {
  let unauthorized = 0;
  const request = async (index: number) => {
    const customer = customers[index % customers.length] as Session;
    const response = await send(customer, '/users/orders?limit=20');
    if (response.status === 401) unauthorized += 1;
    return response;
  };
  await runLoad(request, { ...LOAD, seconds: 2 });
  unauthorized = 0;
  const { requests, failures, p95 } = await runLoad(request, LOAD);
  return {
    passed: failures === 0 && p95 <= P95_THRESHOLD_MS,
    detail: `p95 = ${p95.toFixed(1)} ms, threshold ${P95_THRESHOLD_MS} ms, requests: ${requests}, answered 401: ${unauthorized}, other errors: ${failures - unauthorized}.`,
  };
}

function messageOf(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

const ONE_PIXEL = Buffer.from(
  '/9j/4AAQSkZJRgABAQAAAQABAAD/2wBDAP//////////////////////////////////////////////////////////////////////////////////////wAALCAABAAEBAREA/8QAFAABAAAAAAAAAAAAAAAAAAAAAP/EABQQAQAAAAAAAAAAAAAAAAAAAAD/2gAIAQEAAD8AP//Z',
  'base64',
);
