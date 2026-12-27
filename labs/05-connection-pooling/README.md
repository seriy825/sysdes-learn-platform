# 05. Connection pooling

This lesson starts from the healthy shop.

## Symptom

The shop grew, so the API was scaled out to four replicas behind a load balancer. Since then every endpoint answers 500 under load, and `sorry, too many clients already` appears in the log. We measured 200 virtual users without pauses for 30 s:

| Request | count | errors | p50, ms | p95, ms |
|---|---|---|---|---|
| `GET /api/products` | 18,133 | 4,103 | 27 | 266 |
| `GET /api/products/:id` | 13,016 | 2,938 | 25 | 265 |
| `GET /api/users/me` | 5,181 | 1,154 | 26 | 258 |
| `GET /api/users/orders` | 13,118 | 4,178 | 60 | 392 |
| `POST /api/orders` | 2,607 | 712 | 90 | 349 |

One request in four failed. Right after the load even `make psql` could not connect.

Conditions: profile `small`, database limited to 2 CPU and 2 GB, each API replica to 0.5 CPU, a machine with 4 CPU. Your numbers will differ, but there must be errors on every endpoint.

Scale simulation: PostgreSQL runs with `max_connections=30`, like a small managed database. The API replicas get half of the usual CPU, because four of them share one machine with the database and the load. There are no artificial delays.

## Getting started

```bash
cd labs/05-connection-pooling
make up
make seed                          # profile small, a few seconds
make load VUS=200 DURATION=30s     # shows the symptom
```

Run all the commands below in this folder. This lesson has its own load, `load/rush.js`: every virtual user sends the next request without a pause. `make load` ends with an error while requests fail. After a load wait about 10 seconds before the next command, because until then the database may refuse it too. `make load` then fails with `sorry, too many clients already`. `make up` says only `service "migrate" didn't complete successfully: exit 1`: your migrations are fine, `docker compose logs migrate` shows the same refusal. Repeat the command a little later. `make check` waits by itself.

## Task

Make the API survive 200 parallel requests, and make it fail quickly and clearly when the database cannot serve. Keep all four replicas. You may change the code in `api/` and the settings in `compose.yml`, except the limits `cpus` and `mem_limit`. Run `make up` after every change.

## Acceptance criteria

`make check` tests the behavior, not the names of the settings:

- with 200 parallel requests of different kinds there are no errors, and p95 is at most 3000 ms;
- during that load there are at most 20 client connections to PostgreSQL. The connection of the check and those opened inside the database container, such as `make psql`, do not count;
- while one order per replica waits for a locked product, all other requests still succeed;
- while the database is blocked, 100 requests arrive at once. Within 5 s at least 80 of them get a 503. The other 20 may hold a connection, so it does not matter whether they wait or how they end;
- after that the API recovers by itself;
- at least four replicas answer;
- creating an order still works.

## Where to start

Open `make psql` **before** the load, because afterwards it may not get in. Then start `make load` in a second terminal and repeat this query in the console:

```sql
SELECT client_addr, state, count(*)
FROM pg_stat_activity
WHERE backend_type = 'client backend'
GROUP BY client_addr, state
ORDER BY client_addr, state;
```

Every API replica has its own `client_addr`. An empty one is a local connection, for example your console. `\watch 1` repeats the last query every second. To see what the server allows, run `SHOW max_connections;`.

`docker compose logs api` shows the errors, and `docker compose logs lb` shows which replica answered.

The course connects to PostgreSQL as a superuser, so the API can also take the connections that `superuser_reserved_connections` keeps for the administrator (3 by default). That is why `make psql` is locked out. A real application must not connect as a superuser.

## Hints

<details>
<summary>Hint 1: where to look</summary>

Who refuses the request: the API, or somebody behind it? Read the first error in `docker compose logs api` completely, and compare the number of connections in `pg_stat_activity` with what the server allows.

</details>

<details>
<summary>Hint 2: what the cause is</summary>

A setting that looks harmless for one process is multiplied by the number of processes. Which one is it here, and what is the product? Who else needs connections to this database?

</details>

<details>
<summary>Hint 3: there are no errors any more, but the check does not pass</summary>

If the check complains about the number of connections, you moved the limit instead of using less. Would the database do more work with 200 connections on 2 CPU?

If requests hang while the database is blocked, ask what a request does when all connections of its replica are busy. How long is it allowed to do that? Look at the options in the [node-postgres documentation](https://node-postgres.com/apis/pool) and their defaults.

</details>

<details>
<summary>Hint 4: the requests fail in time, but with the wrong status</summary>

An error that no code handles becomes a 500: "there is a bug in the server". Here the server is healthy but overloaded, and a retry a little later makes sense. Every endpoint can meet this error, so look for one place in NestJS that sees all exceptions. Be careful to change the status of this error only.

</details>

## What to think about next

<details>
<summary>Open when the check has passed: there are answers here</summary>

1. **Rolling deploy.** Old and new replicas run at the same time, and each brings its own pool. We started 8 replicas with the reference solution: 8 pools of 4 are 32 connections, more than the 30 of the server. Under the load of 200 virtual users 4.7% of the requests got a 503. So the budget must cover the largest number of replicas during a deploy, not the usual one. With PgBouncer the same 8 replicas used 16 connections and there were no errors.
2. **The timeout is per connection, not per request.** `GET /api/users/orders` takes a connection three times, one after another. How long can this request wait in the worst case? What would a deadline for the whole request look like?
3. **Requests that already have a connection still wait.** The acquire timeout does not help them. `statement_timeout` and `lock_timeout` in PostgreSQL do. Which values fit an API, and why should a migration have different ones?
4. **Long transactions.** A transaction keeps its connection until it ends. What happens to the pool if the code calls a payment service between `BEGIN` and `COMMIT`?
5. **The health check.** `/api/health` asks the database, so during an outage all replicas are unhealthy at once. What would an orchestrator do that restarts unhealthy containers? Would it help?

</details>

## Measurements

<details>
<summary>Open after your own attempt: a comparison of the variants</summary>

Measured with `make check`: 200 parallel requests for 15 s, then 100 requests while the database is blocked for 5 s. Each cell is the range over all runs. We measured in several sessions on machines of the same kind (4 CPU), and the same variant was up to two times slower in one session than in another. So compare p95 and throughput only within one session:

- The start, `max_connections=300`, the reference and PgBouncer were measured in several sessions, so their ranges are wide.
- Pool 1 and pool 4 without a timeout: 3 runs each, only in the fastest session. The reference had a p95 of 512-698 ms and 1710-1970 requests per second there.

| Variant | Errors | p95, ms | Requests per second | Peak connections | 100 requests, database blocked |
|---|---|---|---|---|---|
| start: 4 pools of 50 | 21-33% | 276-669 | 1015-1830 | 29 | 71 get a 500, 29 hang |
| `max_connections=300` | 0 | 174-823 | 1096-1980 | 132-198 | all 100 hang |
| pool 1, no timeout | 0 | 711-761 | 1588-1733 | 4 | all 100 hang |
| pool 4, no timeout | 0 | 670-698 | 1748-1818 | 16 | all 100 hang |
| reference: pool 4, timeout 2 s, 503 | 0 | 512-1226 | 954-1970 | 16 | 84 get a 503 after 2.0-2.1 s, 16 hang |
| PgBouncer, 16 server connections | 0 | 184-569 | 1187-2224 | 16 | 84 get a 503 after 2.1-2.4 s, 16 hang |

- At the start the p95 looks good because a refused request is a fast one. Never read latency without the error rate.
- About 200 connections instead of 16 gave little more throughput. Compared within one session, the average was 6% above the reference in one and 14% in another: here the CPU sets the limit, not the number of connections. The p95 did get better. With a small pool the requests queue in the API, and a request with several queries queues several times. The price is about 200 connections on a server that must also serve everybody else.
- A pool of 1 is almost as fast in this load, because the queries are short: compare it with pool 4, from the same session. But then a single slow order stops its whole replica: 0 of 100 other requests succeeded.

</details>

## Interview questions

<details>
<summary>1. Ten instances of a service and one Postgres: how do you manage the connections?</summary>

Start from the server: `max_connections` minus the superuser reserve, minus what migrations, backups, monitoring and other services need. The rest is the budget. Divide it by the largest number of instances, including a rolling deploy and autoscaling, and you have the pool size. Add an acquire timeout and answer 503 when it expires. Watch the number of connections and the time spent waiting for one. If the result is too small, or the number of instances changes often, put a pooler such as PgBouncer in transaction mode in front of the database.

</details>

<details>
<summary>2. Why not just raise max_connections?</summary>

Every connection is a separate server process, and PostgreSQL sizes some resources, including shared memory, by this setting. More connections do not add CPU or disk: past a certain point the queries only compete with each other. The change also needs a restart, and the next scale-out reaches the new limit. Raising it is fine when the server has free resources and you have measured that it helps.

</details>

<details>
<summary>3. What happens when all connections of the pool are busy?</summary>

The request waits in a queue inside the application. In node-postgres there is no time limit by default (`connectionTimeoutMillis` is 0). If the database hangs, requests pile up, clients give up and retry, and the outage grows. With a limit the request fails quickly, the client gets a 503 with `Retry-After`, and the service recovers as soon as the database does.

</details>

<details>
<summary>4. What are the pooling modes of PgBouncer, and what breaks in transaction mode?</summary>

Session: a client keeps the server connection until it disconnects. Transaction: only until the transaction ends. Statement: only for one statement, so there are no multi-statement transactions. In transaction mode the next transaction may run on another connection, so everything that lives in a session breaks: `SET`, `LISTEN`, session advisory locks, SQL `PREPARE`, temporary tables that outlive a transaction. Prepared statements at the protocol level work if `max_prepared_statements` is above 0.

</details>

<details>
<summary>5. The pool is exhausted, but the database is almost idle. What do you check?</summary>

Who holds the connections, and in which state. `idle in transaction` in `pg_stat_activity` means that the code opened a transaction and does something else, for example calls another service. If the connections are `idle` but the pool says that all are taken, the code probably does not return them on an error path. If they are `active` and wait for a lock, find the session that holds it.

</details>

## At work

<details>
<summary>Open when the check has passed: there are answers here</summary>

- After every scale-out multiply again: pool size × number of instances, for all services that use the database.
- Set the acquire timeout from the first day. The default in node-postgres is to wait forever.
- In serverless every running function instance has its own pool, and the platform decides how many instances there are. A pool of 1 per instance does not limit the total. You need a pooler outside the functions, or a limit on their concurrency.
- Connect the application as an ordinary user, so that the administrator can still get in when the slots are taken.

When **not** to add PgBouncer:

- the pools of the application fit into the budget, also during a deploy: PgBouncer is one more hop, one more thing to monitor and one more point of failure;
- the code relies on session features and cannot give them up;
- the database is slow because of slow queries or long transactions: a pooler does not make them faster, it only moves the queue.

</details>

## Resources

- [PgBouncer features](https://www.pgbouncer.org/features.html), official: pooling modes and what does not work in each
- [PgBouncer configuration](https://www.pgbouncer.org/config.html), official: all settings and their defaults
- [node-postgres: pooling](https://node-postgres.com/features/pooling), official: how a pool lends its connections and gets them back
- [node-postgres: Pool](https://node-postgres.com/apis/pool), official: all options and their defaults
- [Connections and Authentication](https://www.postgresql.org/docs/current/runtime-config-connection.html), PostgreSQL documentation: `max_connections` and `superuser_reserved_connections`
- [How Connections Are Established](https://www.postgresql.org/docs/current/connect-estab.html), PostgreSQL documentation: one process per connection
- [Number Of Database Connections](https://wiki.postgresql.org/wiki/Number_Of_Database_Connections), PostgreSQL wiki: how the number of connections and the throughput are related
- [pg_stat_activity](https://www.postgresql.org/docs/current/monitoring-stats.html#MONITORING-PG-STAT-ACTIVITY-VIEW), PostgreSQL documentation
- [Client Connection Defaults](https://www.postgresql.org/docs/current/runtime-config-client.html), PostgreSQL documentation: settings of a session and its statements

Ready solution, with spoilers: [solution](solution/README.md).
