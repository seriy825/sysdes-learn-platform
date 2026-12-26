# 01. Baseline: what exactly is slow

Users write: "the shop is slow". Which page, for whom and by how much, nobody knows. The task of this lesson is to find the slow spot from data, not from guesses. You do not need to fix anything yet.

## Preparation

This lesson has no app of its own: it measures the app of [lesson 02](../02-indexes/README.md) before the fix. Run all commands in that lesson's folder:

```bash
cd labs/02-indexes
make up-observability
make seed
```

If the database is already filled, `make seed` changes nothing. Grafana: http://localhost:3001, login `admin`, password from `.env`. It opens the API dashboard right away.

## Step 1. Apply load

```bash
make reset-stats
make load
```

k6 runs 5 virtual users for 60 seconds: catalog, product page, profile, orders, purchases. The users are random, and some of the requests come from a customer with a very long history. At the end it prints a table with every route.

While the load is running, watch the dashboard.

## Step 2. Read the percentiles

p50 is the time within which half of the requests finished. p95 is the time within which 95% finished, while one in twenty was slower. The average hides those users, so look at p95 and p99.

1. Which route is slower than the others, and how many times slower?
2. How much does its p95 differ from its p50?
3. How does the picture change with `make load VUS=10`? What grows faster: RPS or latency?
4. Are there any 5xx errors? Can a service be "error-free" and still unusable?

## Step 3. Go down to the database

```bash
make top-queries
```

The table is based on `pg_stat_statements`: how many times a query ran, and how much time it took in total and on average.

5. Which queries take almost all of the database time? How many are there?
6. Why is the list sorted by total time and not by average time?
7. Which API route do these queries belong to?

## Step 4. Check the logs

```bash
docker compose logs --tail 20 api
```

Every request is one line of JSON: `requestId`, `route`, `status`, `durationMs`. The client receives the same id in the `X-Request-Id` header, so a complaint can be traced to a specific line.

8. Why do the metrics contain the pattern `/api/products/:id` and not the real address?

## Result

Write down the baseline. Without these numbers you cannot prove that a fix helped. Copy the table into your notes and fill it in:

| | My value |
|---|---|
| Data profile, VUs, duration | |
| CPU and memory limits of the database and the API | |
| The slowest route | |
| Its p50 and p95, ms | |
| The same route for the heavy user, p95, ms | |
| The second slowest route and its p95, ms | |
| Total requests per second | |
| The two main SQL queries and the share of time of each, % | |

**The lesson is complete when:**

- the table is filled in, and a repeated `make load` gives a p95 of the slowest route that differs by no more than about a third;
- you can name the slow route and the tables its expensive queries read, and show how you know;
- you have answered the eight questions above and compared them with the answers.

Take these numbers to [lesson 02](../02-indexes/README.md).

<details>
<summary>Answers for self-check</summary>

Our measurement: 5 VUs, 60 s, full profile, limits: database 2 CPU and 2 GB, API 1 CPU.

| Route | p50, ms | p95, ms |
|---|---|---|
| GET /api/products | 5.9 | 52 |
| GET /api/products/:id | 5.3 | 46 |
| GET /api/users/me | 4.4 | 50 |
| GET /api/users/orders | 2523 | 4241 |
| POST /api/orders | 27 | 71 |

1. `GET /api/users/orders`; by p95 it is about 60-90 times slower than the others.
2. In our measurement p95 is 1.7 times p50. All requests are slow, not just rare exceptions.
3. When the database CPU is fully busy, new queries wait in a queue: latency grows, and RPS hardly does.
4. We had no errors. But for a user, an answer after 4 seconds is almost the same as an error.
5. Two queries: to `order_items` (69% of the time) and to `orders` (31%).
6. Total time shows where the database resource goes. A 5 ms query called a million times can cost more than a single 5-second query.
7. Both belong to `GET /api/users/orders`.
8. Every new label value creates a separate time series. 100 thousand products would give 100 thousand series for every bucket.

</details>

## At work

- Start with a measurement, before any optimization.
- Compare "before" and "after" with the same data, load and limits.
- A load generator on the same machine takes CPU from it. That is good enough for a relative comparison, but not for estimating production capacity.
- A prototype without users does not need a full monitoring setup. Logs and `pg_stat_statements` are enough at the start.

## Resources

- [pg_stat_statements](https://www.postgresql.org/docs/current/pgstatstatements.html), PostgreSQL documentation
- [Thresholds in k6](https://grafana.com/docs/k6/latest/using-k6/thresholds/): how to turn a load test into an automated check
- [Instrumenting Node.js with OpenTelemetry](https://grafana.com/docs/opentelemetry/instrument/node/), useful later
