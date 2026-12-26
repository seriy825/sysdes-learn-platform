# System Design course: topic list

Research date: 2026-12-26. The app: a small e-commerce shop (users, products, orders, order_items), Next.js + NestJS + PostgreSQL + Redis, everything in Docker Compose.

Resource marks: ✅ the page was opened and read; 🔎 the URL was seen only in search results.

## How to read the metrics and the scale

- All "before / after" numbers are **targets, not measurements, until the lab has measured them**. The platformer and the tester must take the actual baseline on their own machine and set the thresholds from it.
- The machine: 4 CPU, 16 GB RAM. The load generator (k6) runs on the same machine and takes CPU from it, so it needs a limit too.
- **Profile S (`PROFILE=full` in the repository):** 1M users, 100k products, 5M orders, ~15M order_items. The seed goes straight into the database (`generate_series` / `COPY`) and is skewed: there are "heavy" users and "hot" products.
- **Profile L (optional, for topics 19-20):** 10M users, 30M orders, 60M order_items. It needs much more disk space and seeding time (the size has not been measured).
- **"10M / 100M users" on one machine is a simulation:** we cut `mem_limit` / `cpus` of PostgreSQL so that the data does not fit in memory, raise the RPS, and add latency with Toxiproxy. We do not really reproduce 100M users: we reproduce the *mechanism* of the problem.
- Replicas and shards on one host share its CPU and disk. The gain is visible only if every container has its own small `cpus` limit, and it does not prove a gain on real hardware.

## Contents

| Level | Topics |
|---|---|
| L1. Up to 1M users, one server: queries and correctness | 01-07 |
| L2. Up to ~10M: horizontal scaling and taking load off the database | 08-15 |
| L3. 10M-100M: scaling the data | 16-20 |
| L4. Reliability and distributed systems | 21-26 |
| Interview preparation | classic problems, order of the answer, load estimates |

---

# L1. Up to 1M users

## 01. Baseline: load testing and basic observability
- **Symptom:** "the site is slow", but nobody knows where: `GET /api/products`, `/api/users/orders`, the home page.
- **Cause:** there are no metrics, percentiles, structured logs or load scenario.
- **Where to look:** RPS, p50/p95/p99, error rate; `pg_stat_statements`; a correlation id in the logs; k6 thresholds.
- **Patterns and trade-offs:** RED/USE metrics, a load test as a regression test. The price: overhead, log volume.
- **Reproduction and metric:** k6 with a mixed scenario against profile S. Before: no numbers. After: a Prometheus/Grafana dashboard and the top 10 queries by total time.
- **Interview:** "The API has become slow. Where do you start?"
- **At work:** always, before any optimization. Do not build a full observability stack for a prototype without users.
- **Prerequisites:** none.
- **Resources:** ✅ https://www.postgresql.org/docs/current/pgstatstatements.html (official) · ✅ https://grafana.com/docs/k6/latest/using-k6/thresholds/ (official) · ✅ https://grafana.com/docs/opentelemetry/instrument/node/

## 02. Indexes and query plans
- **Symptom:** `GET /api/users/orders` takes hundreds of milliseconds or longer.
- **Cause:** a Seq Scan on `orders` and `order_items`; there is no composite index for the `WHERE` + `ORDER BY`. PostgreSQL does not create indexes on foreign keys automatically.
- **Where to look:** `EXPLAIN (ANALYZE, BUFFERS)`; column order (equality, then sort/range); covering index; redundant indexes.
- **Patterns and trade-offs:** B-tree, composite/partial/covering index. Reads get faster, writes get more expensive, and the index takes disk space and memory.
- **Reproduction and metric:** profile `full`, no indexes. In the lesson: `make load` with 5 VUs, p95 of the route 4241 ms → 6 ms; `make check` with 10 parallel requests, p95 threshold 200 ms (measured: 11,800 ms at the start and 36 ms with the solution). 50 VUs are not needed: before the fix, RPS hardly grows even between 5 and 10 VUs. The plan shows an Index Scan instead of a Seq Scan.
- **Interview:** "Which index does 'my latest orders' need, and why this column order?"
- **At work:** the most common cause of a slow query. Do not index small tables, or columns "just in case", especially under a write-heavy load.
- **Prerequisites:** 01.
- **Resources:** ✅ https://www.postgresql.org/docs/current/indexes-multicolumn.html (official; also covers skip scan) · ✅ https://www.postgresql.org/docs/current/using-explain.html (official) · ✅ https://use-the-index-luke.com/

## 03. N+1 queries
- **Symptom:** the "My orders" page with its products runs 100+ SQL queries for one HTTP request.
- **Cause:** the ORM or a loop loads the relations one record at a time.
- **Where to look:** the SQL log, the number of queries per request; JOIN, `IN (...)` batch, eager loading, DataLoader.
- **Patterns and trade-offs:** batching. A big JOIN can duplicate rows and fetch too much; two queries with `IN` are sometimes better.
- **Reproduction and metric:** Toxiproxy adds 1-2 ms between the api and the database (on localhost the problem is almost invisible). Rough target: 100+ queries and p95 300 ms → 2-3 queries and <50 ms.
- **Interview:** "What is N+1 and how do you detect it in production?"
- **At work:** any list with relations loaded through an ORM. Do not merge everything into one giant JOIN for the sake of "a single query".
- **Prerequisites:** 01, 02.
- **Resources:** ✅ https://www.prisma.io/docs/orm/prisma-client/queries/query-optimization-performance (official) · ✅ https://use-the-index-luke.com/sql/join/nested-loops-join-n1-problem

## 04. Pagination: offset vs keyset (cursor)
- **Symptom:** `GET /api/products?page=5000` is much slower than the first page; the feed shows duplicates and gaps.
- **Cause:** `OFFSET` reads the skipped rows and throws them away; inserts shift the window; `COUNT(*)` over the whole table.
- **Where to look:** keyset on `(created_at, id)` and an index for it; whether an exact total is needed.
- **Patterns and trade-offs:** cursor pagination. Fast and stable, but there is no jump to an arbitrary page.
- **Reproduction and metric:** profile S, deep pages. Rough target: p95 of hundreds of ms → <30 ms at any depth.
- **Interview:** "Design a pagination API for a feed."
- **At work:** large lists, exports, infinite scroll. For a small admin panel with page numbers, offset is fine.
- **Prerequisites:** 02.
- **Resources:** ✅ https://use-the-index-luke.com/no-offset · ✅ https://www.postgresql.org/docs/current/indexes-multicolumn.html (official) · ✅ https://wiki.postgresql.org/images/3/35/Pagination_Done_the_PostgreSQL_Way.pdf

## 05. Connection pooling
- **Symptom:** under load every endpoint returns 500 `too many clients already` or waits for a connection.
- **Cause:** every PostgreSQL connection is a separate process; the sum of the app pools exceeds `max_connections`; long transactions hold connections.
- **Where to look:** pool size × number of instances; `pg_stat_activity`; PgBouncer transaction mode and what does not work in it (session `SET`, `LISTEN`, session advisory locks; prepared statements only at the protocol level and with `max_prepared_statements` > 0).
- **Patterns and trade-offs:** pooling, fail fast with an acquire timeout. Transaction mode saves connections but takes away session features.
- **Reproduction and metric:** `max_connections=30`, pool 50, k6 with 200 VUs. Error rate >0 → 0; connections to the database ≤20-30.
- **Interview:** "10 instances of a service and one Postgres: how do you manage the connections?"
- **At work:** after scaling out the instances, and in serverless. Do not add PgBouncer while the pool in the app is enough.
- **Prerequisites:** 01.
- **Resources:** ✅ https://www.pgbouncer.org/features.html (official) · ✅ https://www.pgbouncer.org/config.html (official) · ✅ https://node-postgres.com/features/pooling (official; returning a client to the pool) · ✅ https://node-postgres.com/apis/pool (official; `max` is 10 by default, `connectionTimeoutMillis` is 0 by default, that is, no timeout)

## 06. Race conditions: overselling stock
- **Symptom:** parallel `POST /api/orders` requests for the last item sell more than there is; `stock < 0`.
- **Cause:** read-modify-write in the app under Read Committed.
- **Where to look:** atomic `UPDATE ... SET stock = stock - $n WHERE stock >= $n`; `SELECT ... FOR UPDATE`; optimistic locking by version; isolation levels and a retry on SQLSTATE 40001; deadlocks and lock order.
- **Patterns and trade-offs:** pessimistic vs optimistic locking. Locks create a queue on a hot row, optimistic locking causes retries.
- **Reproduction and metric:** stock=100, 500 parallel orders. Before: >100 sold. After: exactly 100, no negative stock.
- **Interview:** "Ticket sales: how do you avoid selling one seat twice?"
- **At work:** stock, balances, bookings, coupons. Do not reach for a distributed lock when one transaction in one database is enough.
- **Prerequisites:** 01.
- **Resources:** ✅ https://www.postgresql.org/docs/current/transaction-iso.html (official) · ✅ https://www.postgresql.org/docs/current/explicit-locking.html (official)

## 07. Idempotency
- **Symptom:** a double click, or a retry after a dropped connection, creates two orders / two payments on `POST /api/orders`.
- **Cause:** the client does not know whether the request went through, and the server does not recognize the repeat.
- **Where to look:** `Idempotency-Key`; unique constraint; storing the key in the same transaction; the saved response; parallel requests with the same key; TTL; the same key with a different body.
- **Patterns and trade-offs:** idempotency key, natural idempotency. You need storage for the keys and a policy for how long they live.
- **Reproduction and metric:** Toxiproxy cuts off the response and the client retries; 1000 orders with 10% repeats. Duplicates >0 → 0.
- **Interview:** "How do you make a payment API safe to retry?"
- **At work:** payments, webhooks, queue consumers. Not needed for GET and for naturally idempotent operations.
- **Prerequisites:** 06.
- **Resources:** ✅ https://docs.stripe.com/api/idempotent_requests (official) · ✅ https://datatracker.ietf.org/doc/draft-ietf-httpapi-idempotency-key-header-09 (IETF draft, not an RFC)

# L2. Up to ~10M users

## 08. Stateless scaling and load balancing
- **Symptom:** after starting 3 copies of the api, the user keeps getting logged out, and uploaded files appear and disappear.
- **Cause:** sessions and files live in the memory or on the disk of one instance; one copy of Node mostly uses one core for JS.
- **Where to look:** move state out to Redis / JWT / object storage; nginx upstream (round-robin, `least_conn`); health/readiness checks; graceful shutdown; why sticky sessions are a workaround.
- **Patterns and trade-offs:** horizontal scaling, L7 load balancer. Network dependencies appear; the LB itself can become a single point of failure.
- **Reproduction and metric:** api with `cpus: 0.5`, replicas 1 → 4 behind nginx. Rough target: RPS grows about 2.5-3.5 times if the database is not the bottleneck. Keep in mind: nginx must re-resolve the DNS of the replicas (`resolve`) or be restarted.
- **Interview:** "How do you scale the web tier, and where do you keep sessions?"
- **At work:** HA and zero-downtime deploys. Do not scale out when the database is the limit.
- **Prerequisites:** 01, 05.
- **Resources:** ✅ https://nginx.org/en/docs/http/ngx_http_upstream_module.html (official) · ✅ https://docs.docker.com/reference/compose-file/deploy/ (official) · ✅ https://nextjs.org/docs/app/guides/self-hosting (official)

## 09. Caching: cache-aside and invalidation
- **Symptom:** `GET /api/products/:id` and the home page load the database with the same reads over and over; after adding a naive cache, the old price is shown.
- **Cause:** hot data is read from the database every time; there is no invalidation strategy.
- **Where to look:** read/write ratio; cache-aside, TTL, delete after commit; the race "the old value is written after the invalidation"; eviction policy; hit ratio.
- **Patterns and trade-offs:** cache-aside (compare with write-through/write-behind). Speed versus freshness and complexity.
- **Reproduction and metric:** Zipf-distributed reads, `cpus: 1` for the database. Hit ratio >90%, QPS to the database drops several times, rough p95 target 80 ms → <10 ms.
- **Interview:** "How do you invalidate the cache when a price changes?"
- **At work:** read-heavy data that tolerates being slightly stale. Do not cache stock at checkout, and do not use a cache to cure a missing index.
- **Prerequisites:** 02, 08.
- **Resources:** ✅ https://redis.io/docs/latest/develop/use-cases/cache-aside/nodejs/ (official) · ✅ https://github.com/donnemartin/system-design-primer

## 10. Cache stampede (thundering herd) and hot keys
- **Symptom:** once per TTL the p99 of the home page jumps, and the database receives hundreds of identical queries.
- **Cause:** a popular key has expired and all requests go to the database at the same time; identical TTLs.
- **Where to look:** single-flight lock, TTL jitter, stale-while-revalidate, early refresh, `proxy_cache_lock`.
- **Patterns and trade-offs:** request coalescing. Either requests wait for the lock or stale data is served.
- **Reproduction and metric:** a heavy query (~500 ms), TTL 10 s, 500 RPS. Database queries per expiry: hundreds → 1; p99 without spikes.
- **Interview:** "What happens when the hottest key expires?"
- **At work:** expensive queries + high RPS. Not needed with low traffic.
- **Prerequisites:** 09.
- **Resources:** ✅ https://redis.io/blog/how-to-tame-the-thundering-herd-problem/ (official blog) · ✅ https://redis.io/docs/latest/develop/use-cases/cache-aside/nodejs/ (official) · ✅ https://nginx.org/en/docs/http/ngx_http_proxy_module.html (official)

## 11. Files: object storage, HTTP caching, CDN
- **Symptom:** product images go through the API and use up CPU/network; uploading a large file exhausts the memory.
- **Cause:** the app proxies the files and keeps them on the local disk; there is no `Cache-Control`.
- **Where to look:** S3-compatible storage, presigned URLs, immutable names with a hash, ETag, edge cache.
- **Patterns and trade-offs:** large blobs bypass the backend, CDN. Invalidation gets harder; a presigned URL is a bearer token.
- **Reproduction and metric:** SeaweedFS (S3 API) + nginx `proxy_cache` as the "edge" + Toxiproxy latency to the origin. **There is no real geography here, it is a simulation.** Bytes through the api → ~0; edge hit ratio >90%.
- **Important:** the MinIO repository says "THIS REPOSITORY IS NO LONGER MAINTAINED"; the owner archived it on April 25, 2026 and it is read-only; the community edition is distributed only as source code; AIStor Free and AIStor Enterprise are named as alternatives (✅ https://github.com/minio/minio). That is why we use SeaweedFS.
- **Interview:** "How would you design photo upload and delivery?"
- **At work:** any user files. An internal tool in one region does not need a CDN.
- **Prerequisites:** 08.
- **Resources:** ✅ https://docs.aws.amazon.com/AmazonS3/latest/userguide/using-presigned-url.html (official) · ✅ https://developer.mozilla.org/en-US/docs/Web/HTTP/Guides/Caching · ✅ https://github.com/seaweedfs/seaweedfs (official)

## 12. Next.js: rendering and caching
- **Symptom:** the product page takes long to render (a request waterfall); after a price change different instances show different prices; personal data may end up in a shared cache.
- **Cause:** sequential `await`s; everything is dynamic or, on the contrary, cached; by default the cache is local to the instance.
- **Where to look:** Server vs Client Components, `<Suspense>` streaming, `Promise.all`, Cache Components (`use cache`, `cacheLife`, `cacheTag`, `revalidateTag`), shared cache handler, `NEXT_SERVER_ACTIONS_ENCRYPTION_KEY`, `deploymentId`, turning off buffering in nginx.
- **Patterns and trade-offs:** static / cached / streaming rendering (PPR). TTFB and load versus freshness and complexity.
- **Reproduction and metric:** 2 Next instances behind nginx, artificial api latency of 200 ms. Rough TTFB target 600 ms → <100 ms; after `revalidateTag` both instances serve the new price.
- **Interview:** "SSR, SSG, ISR, streaming: what do you choose for a product page and for a user account page?"
- **At work:** public SEO traffic. A private admin panel does not need complex cache modes. The exact APIs depend on the Next.js version, so pin the version.
- **Prerequisites:** 08, 09, 11.
- **Resources:** ✅ https://nextjs.org/docs/app/getting-started/caching (official) · ✅ https://nextjs.org/docs/app/getting-started/fetching-data (official) · ✅ https://nextjs.org/docs/app/guides/self-hosting (official)

## 13. Queues and background jobs
- **Symptom:** `POST /api/orders` takes 3 s (email, PDF invoice) and fails when the email service is down.
- **Cause:** long and unreliable work inside an HTTP request.
- **Where to look:** BullMQ producer/worker, retries with backoff, dead-letter/failed jobs, job idempotency, queue depth, backpressure.
- **Patterns and trade-offs:** async processing. Eventual consistency; delivery is at-least-once, and monitoring is needed. The queue gets a separate Redis with `maxmemory-policy noeviction`: the BullMQ documentation calls it the only setting that guarantees the correct behavior of the queues (✅ https://docs.bullmq.io/guide/going-to-production).
- **Reproduction and metric:** a mock email service with a 2 s delay and 10% errors. p95 of `POST /api/orders` 2+ s → <200 ms; 0 lost emails after a worker restart.
- **Interview:** "What do you move to a queue, and what do you do if a worker crashes halfway?"
- **At work:** email, reports, media processing. Do not move work whose result the user needs right in the response.
- **Prerequisites:** 07.
- **Resources:** ✅ https://docs.bullmq.io/patterns/idempotent-jobs (official) · ✅ https://docs.bullmq.io/guide/retrying-failing-jobs (official) · ✅ https://docs.bullmq.io/guide/nestjs/ (official) · ✅ https://docs.bullmq.io/guide/going-to-production (official)

## 14. Rate limiting
- **Symptom:** a bot hammers `POST /api/auth/login` and search, and ordinary users get timeouts.
- **Cause:** there are no quotas; an in-memory limiter counts separately on every instance.
- **Where to look:** token bucket vs sliding window, the key (IP/user), atomicity in Redis (Lua), the 429 response and `Retry-After`, fail-open vs fail-closed.
- **Patterns and trade-offs:** distributed rate limiter. Protection versus false blocks (NAT) and a dependency on Redis.
- **Reproduction and metric:** one "abusive" k6 scenario + ordinary ones. The p95 of ordinary users returns to the baseline; the limit holds in total across 3 instances.
- **Interview:** "Design a rate limiter." (a classic question)
- **At work:** public and expensive endpoints. Coarse protection is better placed on a proxy/CDN than written by hand.
- **Prerequisites:** 08.
- **Resources:** ✅ https://redis.io/docs/latest/develop/use-cases/rate-limiter/nodejs/ (official) · ✅ https://docs.nestjs.com/security/rate-limiting (official)

## 15. Search
- **Symptom:** `GET /api/products?q=...` with `ILIKE '%...%'` takes seconds, without ranking or typo tolerance.
- **Cause:** a B-tree does not help with a leading wildcard; search needs a different index.
- **Where to look:** first PostgreSQL full text search (GIN, tsvector) and `pg_trgm`; then when a separate search engine is needed and how to keep it in sync.
- **Patterns and trade-offs:** inverted index. A separate engine gives more features but adds eventual consistency and operations work.
- **Reproduction and metric:** 100k-1M products. p95 of seconds → <100 ms.
- **Interview:** "How do you build catalog search and keep the index up to date?"
- **At work:** catalogs, documents. Do not bring in Elasticsearch/OpenSearch while Postgres is enough.
- **Prerequisites:** 02, 04.
- **Resources:** ✅ https://www.postgresql.org/docs/current/textsearch-tables.html (official; tsvector and GIN) · ✅ https://www.postgresql.org/docs/current/textsearch-controls.html (official; ranking with `ts_rank`, which can be expensive) · ✅ https://www.postgresql.org/docs/current/pgtrgm.html (official; indexed `ILIKE` and similarity for typos)

# L3. 10M-100M users (simulation)

## 16. Denormalization, materialized views, aggregates
- **Symptom:** the "top products / revenue for the month" dashboard takes 10+ s and slows down checkout.
- **Cause:** millions of rows are aggregated every time; an index does not remove that amount of work.
- **Where to look:** materialized view, summary table, incremental updates through a job, acceptable staleness; hot counter row; the idea of CQRS.
- **Patterns and trade-offs:** precomputation / read model. Fast reads versus staleness and duplicated write logic. `REFRESH` costs resources. `REFRESH MATERIALIZED VIEW CONCURRENTLY` does not block reads, but it requires at least one `UNIQUE` index on columns only (no expressions, no `WHERE`) and a view that is already populated (✅ https://www.postgresql.org/docs/current/sql-refreshmaterializedview.html).
- **Reproduction and metric:** profile S, a query over all order_items under checkout load. 10 s → <50 ms; the p95 of checkout returns to the baseline.
- **Interview:** "How do you show counters and top lists in real time on a large volume of data?"
- **At work:** reports, feeds, rankings. Not needed if the query is rare and can run at night or on a replica.
- **Prerequisites:** 02, 13.
- **Resources:** ✅ https://www.postgresql.org/docs/current/sql-refreshmaterializedview.html (official) · ✅ https://github.com/donnemartin/system-design-primer

## 17. Read replicas and replication lag
- **Symptom:** the primary is overloaded with reads; after a replica is added, the user does not see the order they have just created in `GET /api/users/orders`.
- **Cause:** streaming replication is asynchronous by default.
- **Where to look:** read/write splitting, read-your-writes (reading from the primary after a write, LSN), `pg_stat_replication`, `synchronous_commit` levels.
- **Patterns and trade-offs:** primary-replica. It scales **reads, not writes**; freshness versus write latency.
- **Reproduction and metric:** 1 primary + 1-2 replicas, each with its own CPU limit; we simulate the lag with `recovery_min_apply_delay = '2s'`. Missing "own" orders >0 → 0; the CPU usage of the primary drops.
- **Interview:** "A user does not see their own comment after posting it. Why, and what do you do?"
- **At work:** read-heavy systems, reports, HA. Do not add replicas until indexes and the cache are exhausted.
- **Prerequisites:** 05, 09.
- **Resources:** ✅ https://www.postgresql.org/docs/current/warm-standby.html (official) · ✅ https://www.postgresql.org/docs/current/runtime-config-replication.html (official)

## 18. Zero-downtime migrations
- **Symptom:** a deploy with `CREATE INDEX` or a column change stops `POST /api/orders`.
- **Cause:** a regular `CREATE INDEX` takes a `SHARE` lock on the table: it conflicts with the `ROW EXCLUSIVE` lock taken by `INSERT` / `UPDATE` / `DELETE` / `MERGE`, so writes wait until the build ends, while reads continue (✅ https://www.postgresql.org/docs/current/explicit-locking.html , ✅ https://www.postgresql.org/docs/current/sql-createindex.html); some forms of `ALTER TABLE` take a heavy lock; old and new code run at the same time.
- **Where to look:** `CREATE INDEX CONCURRENTLY` (outside a transaction, can leave an INVALID index), `lock_timeout`, expand/contract, batched backfill.
- **Patterns and trade-offs:** expand-contract. Safe, but several deploys instead of one.
- **Reproduction and metric:** a migration of a large table under k6. Errors and a write pause of seconds to minutes → 0 errors, no p99 degradation.
- **Interview:** "How do you rename a column in a table with 100M rows without downtime?"
- **At work:** any production system with live traffic. For a small database with a maintenance window it is unnecessary work.
- **Prerequisites:** 02, 08.
- **Resources:** ✅ https://www.postgresql.org/docs/current/sql-createindex.html (official) · ✅ https://www.postgresql.org/docs/current/sql-altertable.html (official) · ✅ https://www.postgresql.org/docs/current/explicit-locking.html (official)

## 19. Partitioning
- **Symptom:** `orders` grows without end: removing old data with `DELETE` takes hours and creates bloat; VACUUM and reports for the last month get more expensive.
- **Cause:** one huge table and its indexes; hot data is mixed with old data.
- **What partitioning gives:** a fast `DETACH`/`DROP` instead of a mass `DELETE`; partition pruning for queries that filter by the partition key; maintenance in parts; smaller "hot" indexes that fit in memory better.
- **What it does NOT give:** by itself it **does not speed up a well-indexed point lookup**. A query without the partition key goes through the indexes of all partitions and can become slower. A unique/primary key must include the partition key. It is not sharding: the server is the same.
- **Where to look:** range by `created_at`, `EXPLAIN` and pruning, the number of partitions, migration without downtime.
- **Patterns and trade-offs:** declarative partitioning. Retention and locality versus a more complex schema and limits on constraints.
- **Reproduction and metric:** profile S/L, the `mem_limit` of the database is smaller than the table. Removing a month: minutes → <1 s; the monthly report reads several times fewer buffers; the point lookup **must not change** (check it and show it honestly).
- **Interview:** "How does partitioning differ from sharding? When will it not help?"
- **At work:** time series, logs, orders with retention. The documentation advises considering it when the table is larger than the RAM of the server.
- **Prerequisites:** 02, 04, 18.
- **Resources:** ✅ https://www.postgresql.org/docs/current/ddl-partitioning.html (official) · ✅ https://www.postgresql.org/docs/current/sql-altertable.html (official; `DETACH PARTITION ... CONCURRENTLY`: a weaker lock, not allowed in a transaction or with a default partition)

## 20. Sharding and consistent hashing
- **Symptom:** the primary has hit its write limit: the latency of `POST /api/orders` grows, and the cache and replicas do not help.
- **Cause:** all writes and all the data are on one node.
- **Where to look:** shard key (`user_id`), co-location of orders and items, cross-shard queries, global ids, hot shard / hot key, resharding, consistent hashing; Citus as a ready-made solution versus routing in the app.
- **Patterns and trade-offs:** horizontal partitioning across nodes. Write scale versus the loss of simple JOINs, transactions and constraints between shards.
- **Reproduction and metric:** 2-4 Postgres containers with `cpus: 0.5` each, write load, routing in NestJS (Citus as an extra step). Rough target: write TPS on 2 shards ≥1.6× of one; when a shard is added, consistent hashing moves a fraction of the keys, while modulo moves almost all of them. **This is a model, the shared disk will limit the result.**
- **Discussion: choosing a data store (SQL vs NoSQL), without a lab.**
  - Types: **key-value** (read and write by key), **document** (a document keeps everything about an object), **wide-column** (columns are grouped into column families) (✅ https://github.com/donnemartin/system-design-primer).
  - When it replaces sharding PostgreSQL yourself: the access patterns are known in advance, queries are mostly by key, and the database itself must handle growth by partitions. An example of such a database: DynamoDB (✅ https://docs.aws.amazon.com/amazondynamodb/latest/developerguide/bp-general-nosql-design.html , official).
  - What is lost (for DynamoDB, not for every NoSQL database): flexible queries (outside the planned patterns they can be expensive and slow, same source); `JOIN` (denormalization instead); large transactions (no more than 100 items) (✅ https://docs.aws.amazon.com/amazondynamodb/latest/developerguide/bp-relational-modeling.html , official).
  - For our shop: orders and stock stay in PostgreSQL; the candidates for key-value are the cart and sessions.
- **Interview:** "Choose a shard key for orders. What will break?" and "SQL or NoSQL for this task, and why?"
- **At work:** a last resort after vertical scaling, caching, replicas and partitioning. Most applications do not need it.
- **Prerequisites:** 07, 10, 17, 19.
- **Resources:** ✅ https://docs.citusdata.com/en/stable/sharding/data_modeling.html (official) · ✅ https://github.com/donnemartin/system-design-primer · ✅ https://nginx.org/en/docs/http/ngx_http_upstream_module.html (official; example of `hash ... consistent`)

# L4. Reliability and distributed systems

## 21. Timeouts, retries, circuit breaker, graceful degradation
- **Symptom:** an external payment/recommendation service is slow, and the whole `checkout` stops, then the catalog too.
- **Cause:** there are no timeouts; retries without backoff multiply the load (retry storm).
- **Where to look:** a timeout on every remote call, capped exponential backoff + jitter, retrying only idempotent operations and only at one level, circuit breaker, fallback, bulkhead, load shedding.
- **Patterns and trade-offs:** fail fast. False positives and partial functionality.
- **Reproduction and metric:** a mock service + Toxiproxy (latency 5 s, dropped connections). The p95 of the other endpoints stays at the baseline; checkout answers with a controlled error in <1 s.
- **Interview:** "A dependency now takes 30 seconds to answer. What happens to the system?"
- **At work:** any network call. A breaker is not needed where there is nothing to return instead and the call is rare: a timeout is enough.
- **Prerequisites:** 01, 07.
- **Resources:** ✅ https://builder.aws.com/content/3EumjoZascWd1oZiEgL8ORlv3qE/timeouts-retries-and-backoff-with-jitter (Amazon Builders' Library) · ✅ https://github.com/nodeshift/opossum (official)

## 22. Transactional outbox and events
- **Symptom:** the order is in the database, but the `order.created` event was not sent (no email, the warehouse was not updated), or the other way round.
- **Cause:** dual write: the database and the broker/queue are not atomic.
- **Where to look:** an outbox table in the same transaction, relay (polling with `FOR UPDATE SKIP LOCKED` or CDC), deduplication in the consumer, event order.
- **Patterns and trade-offs:** transactional outbox + idempotent consumer. At-least-once, delay, outbox cleanup.
- **Reproduction and metric:** kill the api between commit and publish (fault injection), 1000 orders. Lost events >0 → 0; duplicates are processed without effect.
- **Interview:** "How do you reliably write to the database and send a message?"
- **At work:** integration between services. If everything is in one database and losing a notification is not critical, it is unnecessary.
- **Prerequisites:** 07, 13.
- **Resources:** ✅ https://microservices.io/patterns/data/transactional-outbox.html · ✅ https://debezium.io/documentation/reference/transformations/outbox-event-router.html (official) · ✅ https://www.postgresql.org/docs/current/sql-select.html (official; `SKIP LOCKED` for queue-like tables)

## 23. Multi-step processes: saga and compensations
- **Symptom:** the payment went through and the stock reservation failed: the money is charged, there is no order.
- **Cause:** a business operation spans several systems without a common transaction.
- **Where to look:** the order state machine, compensating actions, orchestration vs choreography, reservation timeouts, reconciliation.
- **Patterns and trade-offs:** saga. There is no isolation and no automatic rollback; compensations are written by hand.
- **Reproduction and metric:** inventory and payment mocks with 20% failures and restarts. "Stuck" and inconsistent orders >0 → 0 after a set time.
- **Interview:** "Checkout goes through payment, inventory, delivery: how do you keep it consistent?"
- **At work:** external payments and microservices. In a monolith with one database an ordinary transaction is better.
- **Prerequisites:** 06, 21, 22.
- **Resources:** ✅ https://microservices.io/patterns/data/saga.html · ✅ https://learn.microsoft.com/en-us/azure/architecture/patterns/saga (official, Microsoft; compensations, orchestration vs choreography, lack of isolation) · ✅ https://docs.nestjs.com/reliability/workflows (official; `@nestjs/workflows`: durable steps and `compensate` in reverse order; the repository is under the MIT license: ✅ https://github.com/nestjs/workflows)

## 24. Realtime: order status (SSE / WebSocket)
- **Symptom:** the order page polls `GET /api/orders/:id` every second; after a move to push, some clients do not receive events when there are several instances.
- **Cause:** polling wastes resources; the connection lives on one instance, the event is born on another.
- **Where to look:** polling / long polling / SSE / WebSocket; backplane (Redis pub/sub at-most-once or Streams); reconnect and resending what was missed; the SSE limit without HTTP/2.
- **Patterns and trade-offs:** pub/sub fan-out. Permanent connections complicate scaling and deploys.
- **Reproduction and metric:** 5k open clients, 3 instances. Polling RPS of thousands → ~0; delivery in <1 s, no losses after a reconnect.
- **Interview:** "How do you deliver updates to a million connected clients?" (chat, notifications)
- **At work:** chats, statuses, dashboards. If updates come once a minute, polling is simpler and sufficient.
- **Prerequisites:** 08, 22.
- **Resources:** ✅ https://developer.mozilla.org/en-US/docs/Web/API/Server-sent_events/Using_server-sent_events · ✅ https://redis.io/docs/latest/develop/use-cases/pub-sub/ (official) · ✅ https://docs.nestjs.com/http/server-sent-events (official)

## 25. Observability 2: distributed tracing, SLO, alerts
- **Symptom:** an order "sometimes takes 8 seconds", but the path api → queue → worker → payment cannot be pieced together from the logs.
- **Cause:** there is no end-to-end trace context and there are no reliability targets.
- **Where to look:** OpenTelemetry traces, propagation through the queue, SLI/SLO, alerts on symptoms, sampling.
- **Patterns and trade-offs:** tracing + SLO. Storage cost; sampling loses rare cases.
- **Reproduction and metric:** hide a delay in one of the steps. Time to find the cause: "long, from the logs" → the guilty span is visible; the alert fires when the SLO is violated.
- **Interview:** "How do you find out that the system is degrading before the users do?"
- **At work:** several processes/services. For a single monolith topic 01 is enough.
- **Prerequisites:** 01, 13, 22.
- **Resources:** ✅ https://opentelemetry.io/docs/languages/js/getting-started/nodejs/ (official) · ✅ https://sre.google/sre-book/table-of-contents/ (chapters 4 SLO, 6 Monitoring, 10 Alerting)

## 26. Failover, availability and consistency (CAP)
- **Symptom:** the Postgres primary is down and the whole site is down with it, although there is a replica.
- **Cause:** PostgreSQL itself does not detect the failure and does not switch the clients over; the old primary can come back and cause a split-brain.
- **Where to look:** promote, RPO/RTO, sync vs async, fencing, switching the connection string / proxy, behavior during a partition, what can be read in degraded mode.
- **Patterns and trade-offs:** leader-follower failover. Sync replication: less loss, higher latency and a risk that writes stop.
- **Reproduction and metric:** `docker kill` the primary under load, promote the replica. RTO: minutes by hand → a script in <60 s; count the lost confirmed orders with async and with sync.
- **Interview:** "What do you choose during a network partition for stock, and what for the catalog?"
- **At work:** uptime requirements. Do not write your own auto-failover for production: use a managed DB or a ready-made tool.
- **Prerequisites:** 17, 21.
- **Resources:** ✅ https://www.postgresql.org/docs/current/warm-standby-failover.html (official) · ✅ https://github.com/donnemartin/system-design-primer

---

# Interview preparation

## Classic problems and what in the course prepares for them

These are the problems that recur in four public lists: [HI] ✅ https://www.hellointerview.com/learn/system-design/in-a-hurry/problem-breakdowns · [DG] ✅ https://www.designgurus.io/blog/system-design-interview-questions-to-crack-your-next-faang-interview · [ED] ✅ https://www.educative.io/blog/system-design-interview-questions · [GFG] ✅ https://www.geeksforgeeks.org/most-commonly-asked-system-design-interview-problems-questions/amp/

These are lists by the authors of interview preparation sites, not statistics of real interviews: none of them backs the frequency of questions with numbers. The "topics" and "does NOT cover" columns are the researcher's assessment.

| Problem | In lists | Course topics | What the course does NOT cover for this problem |
|---|---|---|---|
| URL shortener | HI, DG, ED, GFG | 02, 09, 14, 20 | generating short unique IDs, choosing redirect codes, click analytics |
| News feed (Twitter / Facebook) | HI, DG, ED, GFG | 04, 09, 13, 16, 20 | fan-out on write vs on read, the "celebrity problem", feed ranking |
| Chat (WhatsApp / Messenger) | HI, DG, ED, GFG | 24, 22, 20, 08 | message order and delivery receipts, presence, offline delivery, group chats, E2E encryption |
| Rate limiter | HI, DG, ED, GFG | 14, 08, 21 | quotas across regions, the limiter as a separate service |
| File storage (Dropbox / Drive) | HI, DG, ED, GFG | 11, 13, 07 | chunked and resumable upload, device sync, deduplication, version conflicts, access rights |
| Video streaming (YouTube / Netflix) | HI, DG, ED, GFG | 11, 13, 09 | transcoding, adaptive bitrate (HLS/DASH), a real multi-region CDN, recommendations |
| Ride sharing (Uber) | HI, DG, ED, GFG | 06, 24, 23 | geo indexes (geohash, quadtree), a stream of coordinates, driver matching |
| Web crawler | HI, DG, ED, GFG | 13, 14, 07 | a URL queue with priorities, robots.txt and politeness, content deduplication, Bloom filter, DNS |
| Payment system | HI, DG, ED, GFG | 07, 06, 22, 23 | ledger (double entry), reconciliation with the bank, PCI DSS, fraud prevention |
| Ticket booking (Ticketmaster) | HI, DG, GFG | 06, 07, 09, 14, 23 | holding seats temporarily with an expiry (23 gives only an overview), a virtual waiting room for peak sales |
| Notification system | HI, DG, GFG | 13, 22, 07, 14 | push / SMS / email channels, user preferences and templates, priorities, fan-out to millions |
| Search autocomplete (typeahead) | DG, ED, GFG | 15, 09, 10 | trie and top-K by prefix, collecting query statistics, a latency budget per keystroke |

One more item is common to all four lists: distributed cache (topics 09, 10, 20 come closest; the course does not teach how to write a cache yourself: eviction, node replication).

## Order of the answer in an interview

Based on Hello Interview (✅ https://www.hellointerview.com/learn/system-design/in-a-hurry/delivery); the times are their guideline.

| Step | Time | What to do |
|---|---|---|
| 1. Requirements | ~5 min | functional and non-functional requirements, with numbers where possible |
| Estimates | within 1 or along the way | calculate only if the result affects a decision; the source advises against calculations for their own sake |
| 2. Data model (core entities) | ~2 min | the main entities, a first draft |
| 3. API | ~5 min | the contract, REST by default |
| (Data flow, if needed) | ~5 min | the processing sequence for pipeline problems |
| 4. High-level design | ~10-15 min | components and data flows |
| 5. Deep dives | ~10 min | non-functional requirements, edge cases, bottlenecks (SQL vs NoSQL, sharding and cache belong here) |

## Back-of-envelope: an example with our shop

All input numbers are **assumptions for practice**, not measurements. The arithmetic was checked with a script.

**Assumptions:** 1M registered users; DAU 10%; 30 requests per active user per day; peak = 5 × average; 10% of DAU place an order per day; 3 items per order; an `orders` row is 200 B, an `order_items` row is 100 B; indexes and overhead double the volume.

| What | Calculation | Result |
|---|---|---|
| DAU | 1M × 10% | 100k |
| Requests per day | 100k × 30 | 3M |
| Average RPS | 3M / 86,400 | ~35 |
| Peak RPS | 35 × 5 | ~175 |
| Orders | 100k × 10% | 10k per day, ~0.12 per second on average (~0.6 at peak) |
| Per year | 10k × 365 | 3.65M orders, ~11M order_items |
| Order storage per year | (3.65M × 200 B + 10.95M × 100 B) × 2 | ~3.7 GB (~18 GB in 5 years) |
| Users | 1M × 1 KB | ~1 GB |
| Images (object storage) | 100k products × 3 × 200 KB | ~60 GB |
| Catalog cache | 100k × 2 KB | ~200 MB for the whole catalog; the hot 20% ~40 MB (without Redis overhead) |
| Outgoing API traffic at peak | 175 RPS × 20 KB | ~3.5 MB/s |

**Conclusions worth saying out loud:** there are very few writes, sharding is not needed; the whole catalog fits in Redis; one PostgreSQL database has enough capacity for years; images stay out of the database. The seed of profile S (5M orders) corresponds to about 1.4 years of such history. The 500 RPS loads in the labs are deliberate stress above the calculated peak.

---

# Why this set

- All required topics from the assignment are here. **Added:** 01 (without a baseline the rest cannot be verified), 16 (scaling reads), 18 (needed before partitioning and in any job), 23 (multi-step processes), 24 (realtime), 26 (CAP/failover).
- **Merged:** stateless + load balancing (08); files + CDN + HTTP caching (11); hot keys within 10 and 20; consistent hashing within 20; backpressure and load shedding within 13 and 21.
- Hello Interview highlights these patterns: realtime updates, contention, multi-step processes, scaling reads, scaling writes, large blobs, long-running tasks (✅ https://hellointerview.substack.com/p/the-7-must-know-patterns-for-system , ✅ https://hellointerview.com/learn/system-design/in-a-hurry/core-concepts). Topics 24, 06, 23, 09/16/17, 20, 11, 13 cover them. System Design Primer (✅ the first 100k characters) gives CDN, LB, replication, sharding, denormalization, cache, async, CAP.
- **Not included:** microservices and service discovery, NoSQL as a separate lab (there is only a discussion of the choice in topic 20), Kubernetes, multi-region, DNS, security/auth as separate topics. Candidates for L5.
- A correction to the example "the database is choking, indexes do not help, we need partitions": partitioning does not solve every situation of this kind. First find out what exactly has hit its limit: reads (09, 16, 17), writes (20) or size/retention (19).

# Stack: NestJS or Express/Fastify

| Metric | Express | NestJS | Fastify | Source |
|---|---|---|---|---|
| Stack Overflow 2025, all | 19.9% | 6.7% | 2.9% | ✅ https://survey.stackoverflow.co/2025/technology |
| SO 2025, professional | 20.3% | 7.4% | 3.1% | same source |
| SO 2026, all (n=10,281) | 15.6% | 5.8% | 3.5% | ✅ https://survey.stackoverflow.co/2026/technology/data/web-framework |
| Job postings, 90-day window in 2026 | 1,266 ("Express.js") | 2,710 | no data | ✅ https://getuhired.co/insights/tech/ |
| Indeed, US (snapshots from different dates) | 2,203 | 362 | 569 | ✅ https://www.indeed.com/q-express.js-jobs.html , https://www.indeed.com/q-Nestjs-jobs.html , https://www.indeed.com/q-Fastify-jobs.html |
| npm weekly (no date) | 205M | 24M | 25M | ✅ https://getcommit.dev/npm/express , https://getcommit.dev/npm/@nestjs%2Fcore , https://getcommit.dev/npm/fastify |

The data is contradictory: Express leads in usage and downloads (partly because it is a transitive dependency, including of NestJS); on job postings getuhired and Indeed show opposite pictures; another source shows 10.2M for `@nestjs/core` on 2026-09-21 (✅ https://www.lurq.run/npm/@nestjs/core). The Indeed numbers are unreliable (different dates, fuzzy matching on "Express"). State of JS 2025 (✅ https://2025.stateofjs.com/en-US/libraries/back-end-frameworks/): according to the text, Express remains the leader and NestJS is growing; the percentages could not be extracted from the page.

**Recommendation:** NestJS on the default Express adapter: it gives structure to a growing app and is visible in job postings, while the Express foundation stays the same; but it is not "the most popular" Node framework.

# Next.js: does it have lessons of its own

Yes, but one topic (12) is enough: by default the server cache is local to the instance, so you need a shared cache handler and coordinated invalidation by tags, a common encryption key for Server Actions, protection from version skew during a rolling deploy, buffering turned off on the proxy for streaming (✅ https://nextjs.org/docs/app/guides/self-hosting), plus the choice of static / cached / streaming in the Cache Components model (✅ https://nextjs.org/docs/app/getting-started/caching). According to SO 2026, 20.6% of respondents use Next.js.
