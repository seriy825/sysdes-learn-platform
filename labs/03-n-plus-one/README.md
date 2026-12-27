# 03. N+1 queries

This lesson starts from the healthy shop.

## Symptom

`GET /api/users/orders` is slow again, but this time the indexes are in place. We measured on the small data profile (50 thousand orders, 150 thousand order items):

| | Ordinary user (12 orders) | Heavy user (5,000 orders) |
|---|---|---|
| SQL statements for one request | 48 | 76 |
| one request, median | 166 ms | 268 ms |

| p95 of the route | Random users | Heavy user |
|---|---|---|
| `make load`, 5 VUs of mixed load | 163 ms | 269 ms |
| 5 parallel requests, as in `make check` | 172 ms | 309 ms |
| 10 parallel requests | 206 ms | 353 ms |

The request returns up to 20 orders. If the heavy user asks for 100 orders with `limit=100`, one request takes 1318 ms and runs 395 statements.

At the same time every single statement is fast. PostgreSQL executes each of them in about 0.1 ms or less, and all of them use an index. Tables ten times larger change almost nothing: with `make reset PROFILE=medium` the same request of the heavy user took 279 ms. The time depends on the number of rows in the response, not on the size of the tables.

Conditions: database limited to 2 CPU and 2 GB, API to 1 CPU, a machine with 4 CPU. Single requests and parallel requests were sent directly to the API, not through the web app. Your numbers will differ but should be of a similar order.

**Simulation:** Toxiproxy stands between the API and the database and delays every answer of the database by 2 ms, because on one machine the network is almost free and in production it is not. Migrations and the `make` commands talk to the database directly.

## Getting started

```bash
cd labs/03-n-plus-one
make up
make seed      # profile small, a few seconds
```

Run all the commands below in this folder. If you restart the `toxiproxy` container by hand, it loses its settings and the API cannot reach the database: `make up` restores them.

## Task

Make `GET /api/users/orders` fast without changing its response. The code is in `api/src/orders/`. You do not need a migration, a new index or a new package. Keep the names of `OrdersService.latest` and of the exported type `OrderView`, because `make explain` and `make check` use them.

```bash
make up      # after every change: builds and starts the new code
make check
make test    # integration tests
make start   # returns to the start of the lesson, your changes go to git stash
```

## Acceptance criteria

`make check` tests the behavior, not the shape of your code:

- one request of the heavy user runs at most 5 SQL statements, including the user lookup, both with `limit=20` and with `limit=100`. Transaction control such as `BEGIN`, `SET TRANSACTION` and `COMMIT` is not counted;
- the response is the same as before: the same orders, items, names, quantities and prices, in the same order;
- a change in the database, for example of a product name or a quantity, is visible in the next response;
- p95 is at most 150 ms with 5 parallel requests, separately for random users and for the heavy user;
- creating an order still works.

## Where to start

Look at the plans first, as in lesson 02:

```bash
make explain USER_ID=1
```

It finds nothing wrong: every statement uses an index and takes about 0.1 ms or less. That is a clue. A plan describes one execution of one statement. It does not show how often the statement runs.

So count the statements of one request:

```bash
make reset-stats
curl -s -o /dev/null -H 'X-User-Id: 1' 'http://localhost:3000/api/users/orders?limit=20'
make top-queries
```

Read the `calls` column. If you see `SELECT $1` there, it is the health check of the API, not your request. `make top-queries` does not list `BEGIN`, `COMMIT` and statements that start with `WITH`. Then repeat with `limit=5` and `limit=100` and see which numbers change.

If you use `docker compose` without `make`, `docker compose exec db psql -c 'SELECT pg_stat_statements_reset()'` does the same as `make reset-stats`.

## Hints

<details>
<summary>Hint 1: count, do not time</summary>

Every line in `make top-queries` looks harmless if you read only the time. Add up the `calls` and compare the sum with the number of orders and items in the response. Then compare the total time in the database with the time the client waits.

</details>

<details>
<summary>Hint 2: where the rest of the time goes</summary>

The API sends a statement and waits until the answer has travelled back. Here that costs at least 2 ms, however fast the database is. How many times does one request wait?

</details>

<details>
<summary>Hint 3: where in the code</summary>

Open `latest` in `api/src/orders/orders.service.ts`. Which calls to the database are inside a loop, and what decides how many times the loop runs? There is more than one such place.

</details>

<details>
<summary>Hint 4: it became faster, but the check does not pass</summary>

If the number of statements did not change, you made the waiting parallel, but the work is the same.

If the number is lower but still differs between `limit=20` and `limit=100`, one of the loops still talks to the database.

If orders are missing from the response, think about what `LIMIT` counts when one order takes several rows.

</details>

<details>
<summary>Hint 5: the direction</summary>

Before you ask for the items, you already know all the orders. Collect the ids first and ask one question about all of them. Then put the rows back to their orders in memory.

</details>

## What to think about next

<details>
<summary>Open when the check has passed: there are answers here</summary>

1. **GraphQL and DataLoader.** In a GraphQL server every field has its own function, and none of them sees the whole list. Where would you collect the ids? DataLoader does it: it gathers the keys requested during one tick of the event loop and calls your batch function once. Create it for each request, otherwise its cache lives too long and can show one user the data of another.
2. **The size of the list.** Here a request has at most 100 orders. What if there were 100 thousand ids? With `IN ($1, $2, ...)` every id is a parameter, and PostgreSQL accepts at most 65,535 of them in one statement. `= ANY($1)` sends one array as one parameter, but the response is still huge. Split the ids into portions, or ask why the list has no limit.
3. **The same between services.** An order service that asks a product service for one product at a time over HTTP has the same problem, and each call is usually more expensive than a statement. The cure is the same: an endpoint that takes a list of ids.
4. **A cache.** If you cache products or order items, their statements disappear while the cache is warm, but a renamed product or a corrected quantity keeps its old value until the entry expires or is deleted. That is why the check of this lesson does not accept a cache. If the cache is Redis and you read one key at a time, the round trips stay: they just go to another server. The first request after a restart is as slow as before. Remove the loop first, then decide whether you need a cache. That is lesson 09.
5. **How to keep it fixed.** The next developer can add a loop again. Which test would notice it? Look for the number of SQL statements in `api/test/api.test.ts` in the ready solution.

</details>

## Measurements

<details>
<summary>Open after your own attempt: a comparison of the variants</summary>

Heavy user, `limit=20`. One request: median of 50. p95: 10 seconds of load with 5 parallel requests, as in `make check`, and separately with 10.

| Variant | Statements | One request, ms | p95, 5 parallel, ms | p95, 10 parallel, ms | `make check` |
|---|---|---|---|---|---|
| start | 76 | 268 | 309 | 353 | fails |
| start, without the added delay | 76 | 68 | 145 | 249 | fails |
| `Promise.all` around both loops | 76 | 44 | 189 | 354 | fails |
| items in one statement, products one by one | 57 | 194 | 235 | 257 | fails |
| ready solution: orders, then items with products | 3 | 15 | 17 | 42 | passes |
| ready solution, without the added delay | 3 | 7 | 17 | 30 | passes |
| one statement, items as JSON | 2 | 11 | 14 | 22 | passes |

`Promise.all` looks like a success as long as you send one request at a time. With 10 parallel requests nothing is left of it.

Going from 76 statements to 3 saved 253 ms. Going from 3 to 2 saved 4 ms, and part of that comes from skipping the objects of the ORM, not from the round trip.

After the fix, the p95 of the route in `make load` dropped from 163 to 14 ms for random users and from 269 to 15 ms for the heavy user.

More variants are in the [solution](solution/README.md).

</details>

## Interview questions

<details>
<summary>1. What is N+1 and how do you detect it in production?</summary>

One query loads a list of N records, and then the code runs one more query for each of them. The number of queries grows with the size of the response.

Slow query logs do not show it, because every query is fast. Signs that do: in `pg_stat_statements`, a simple query by primary key has far more `calls` than there were HTTP requests; a trace of one request is a long ladder of identical short spans; a counter of statements per request grows with the page size; the endpoint is slow, but the database spends little time on each statement.

</details>

<details>
<summary>2. JOIN or a second query with a list of ids?</summary>

A JOIN needs one round trip, but it repeats the columns of the parent in every row, and two independent collections in one JOIN multiply each other. `LIMIT` then counts joined rows, not parents, so the limit must go into a subquery. The second query costs one more round trip, repeats nothing and keeps `LIMIT` simple. For "one" sides, such as the product of an item, a JOIN is usually the natural choice. For collections, both work: measure.

</details>

<details>
<summary>3. Why not just run the queries in parallel with Promise.all?</summary>

The work stays the same: the same number of statements for the API to send and parse and for the database to execute. Only the waiting overlaps, and only up to the size of the connection pool. One request then takes all the connections, and other requests wait in the queue of the pool. It helps when there are a few independent queries, not when their number depends on the data.

</details>

<details>
<summary>4. The endpoint is fast on a laptop and slow in production, with the same data. What do you check?</summary>

The number of statements per request and the time of a round trip to the database. Locally a round trip is almost free. With a database on another host or in another zone, every statement pays for the network, so 76 statements wait 76 times. Without the added delay, the start of this lesson answers in 68 ms instead of 268.

</details>

<details>
<summary>5. How do you protect the code from a new N+1?</summary>

An integration test that counts SQL statements for a short and a long list and expects the same number. In production, a counter of statements per request, as a metric or in the request log, with an alert on growth. In the ORM, no lazy loading by default: relations are loaded where the query is written.

</details>

## At work

Typical places:

- lazy relations in an ORM: reading a property inside a loop runs a query;
- serializers and templates that load something for every element of a list;
- GraphQL resolvers of nested fields;
- a helper such as `getProduct(id)` that is fine for one record and gets called in a loop a year later.

How to catch it:

- a test that counts statements, for one record and for many;
- a counter of statements per HTTP request;
- `calls` in `pg_stat_statements` compared with the number of requests to the endpoint;
- tracing, where the repeated spans are visible at once.

When it is **not** worth fixing, or not with one big JOIN:

- N is small and has a hard limit, for example three records on an internal page;
- a background job where nobody waits, and a loop is easier to restart from the middle;
- several collections of one parent: one JOIN multiplies their rows;
- the related data is needed rarely: load it on request instead of always;
- the goal is "a single query" and not a faster answer. Measure what the last saved statement gives.

## Resources

- [Query optimization](https://www.prisma.io/docs/orm/prisma-client/queries/query-optimization-performance), Prisma documentation: how the n+1 problem appears in an ORM and the ways to solve it
- [Nested loops and the N+1 problem](https://use-the-index-luke.com/sql/join/nested-loops-join-n1-problem), Use The Index, Luke
- [pg_stat_statements](https://www.postgresql.org/docs/current/pgstatstatements.html), PostgreSQL documentation: what `calls` counts and how statements are grouped
- [Limits](https://www.postgresql.org/docs/current/limits.html), PostgreSQL documentation: the number of query parameters
- [LIMIT and OFFSET](https://www.postgresql.org/docs/current/queries-limit.html), PostgreSQL documentation
- [Find options](https://typeorm.io/docs/working-with-entity-manager/find-options/) and [Eager and lazy relations](https://typeorm.io/docs/relations/eager-and-lazy-relations/), TypeORM documentation: `relations`, `relationLoadStrategy`
- [Pool](https://node-postgres.com/apis/pool), node-postgres documentation: the size of the pool and its queue
- [DataLoader](https://github.com/graphql/dataloader): batching and a cache for one request

Ready solution, with spoilers: [solution](solution/README.md).
