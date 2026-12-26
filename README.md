# System design in practice

A small online shop used to work through the problems of growth. In every lesson the app works, but something in it cannot cope with the data volume, the load or a failure. You find the cause, fix the code and prove the result with a measurement.

Stack: NestJS (Express), Next.js, PostgreSQL, k6, Prometheus and Grafana. Everything runs in Docker.

## Quick start

In the repository folder:

```bash
cd labs/02-indexes
make up
make seed
```

Open http://localhost:3000. This is the app for the first two lessons. Start with [lesson 01](labs/01-baseline/README.md), where you find the slow spot, and fix it in [lesson 02](labs/02-indexes/README.md).

`make seed` creates 1 million users, 100 thousand products, 5 million orders and about 15 million order items. On our machine (4 CPU, database limited to 2 CPU and 2 GB) it took 2.5 minutes.

The same without `make`:

```bash
cd labs/02-indexes
cp .env.example .env
docker compose up -d --wait
docker compose exec -T db psql -f /sql/seed.sql
```

### What you need

- Docker with Compose v2, `git` and `make`. You do not need to install Node.js or `psql`. On Windows, work inside WSL. The path to the repository folder must not contain spaces.
- At least 8 GB of RAM. The database container is limited to 2 GB, the API to 512 MB.
- At least 2 CPU cores, preferably 4: the database can use 2 cores, the API and k6 one each.
- About 15 GB of disk space: the database with its WAL takes 4-5 GB, the rest is images and the build cache. Every lesson has its own database; `make destroy` deletes one you no longer need.

Tested on Linux amd64 with Docker 29 and Compose 5.8. Other platforms (arm64, macOS, Windows) have not been tested.

## Lessons

Every lesson lives in its own folder with its own copy of the API, its own database and its own compose project. They all use the same ports, so run one lesson at a time. If a port is taken, `make up` tells you which project holds it. To run the same lesson from a second copy of the repository, set another `COMPOSE_PROJECT_NAME` and other ports in its `.env`. Until you do, `make` refuses to touch the containers and data of the first copy. Plain `docker compose` commands do not check this.

| No. | Topic | Status |
|---|---|---|
| 01 | [Baseline: load testing and basic observability](labs/01-baseline/README.md) | ready |
| 02 | [Indexes and query plans](labs/02-indexes/README.md) | ready |
| 03 | [N+1 queries](docs/topics.md#03-n1-queries) | planned |
| 04 | [Pagination: offset vs keyset (cursor)](docs/topics.md#04-pagination-offset-vs-keyset-cursor) | planned |
| 05 | [Connection pooling](docs/topics.md#05-connection-pooling) | planned |
| 06 | [Race conditions: overselling stock](docs/topics.md#06-race-conditions-overselling-stock) | planned |
| 07 | [Idempotency](docs/topics.md#07-idempotency) | planned |
| 08 | [Stateless scaling and load balancing](docs/topics.md#08-stateless-scaling-and-load-balancing) | planned |
| 09 | [Caching: cache-aside and invalidation](docs/topics.md#09-caching-cache-aside-and-invalidation) | planned |
| 10 | [Cache stampede (thundering herd) and hot keys](docs/topics.md#10-cache-stampede-thundering-herd-and-hot-keys) | planned |
| 11 | [Files: object storage, HTTP caching, CDN](docs/topics.md#11-files-object-storage-http-caching-cdn) | planned |
| 12 | [Next.js: rendering and caching](docs/topics.md#12-nextjs-rendering-and-caching) | planned |
| 13 | [Queues and background jobs](docs/topics.md#13-queues-and-background-jobs) | planned |
| 14 | [Rate limiting](docs/topics.md#14-rate-limiting) | planned |
| 15 | [Search](docs/topics.md#15-search) | planned |
| 16 | [Denormalization, materialized views, aggregates](docs/topics.md#16-denormalization-materialized-views-aggregates) | planned |
| 17 | [Read replicas and replication lag](docs/topics.md#17-read-replicas-and-replication-lag) | planned |
| 18 | [Zero-downtime migrations](docs/topics.md#18-zero-downtime-migrations) | planned |
| 19 | [Partitioning](docs/topics.md#19-partitioning) | planned |
| 20 | [Sharding and consistent hashing](docs/topics.md#20-sharding-and-consistent-hashing) | planned |
| 21 | [Timeouts, retries, circuit breaker, graceful degradation](docs/topics.md#21-timeouts-retries-circuit-breaker-graceful-degradation) | planned |
| 22 | [Transactional outbox and events](docs/topics.md#22-transactional-outbox-and-events) | planned |
| 23 | [Multi-step processes: saga and compensations](docs/topics.md#23-multi-step-processes-saga-and-compensations) | planned |
| 24 | [Realtime: order status (SSE / WebSocket)](docs/topics.md#24-realtime-order-status-sse--websocket) | planned |
| 25 | [Observability 2: distributed tracing, SLO, alerts](docs/topics.md#25-observability-2-distributed-tracing-slo-alerts) | planned |
| 26 | [Failover, availability and consistency (CAP)](docs/topics.md#26-failover-availability-and-consistency-cap) | planned |

### How a lesson works

1. Read the README of the lesson and reproduce the symptom.
2. Find the cause with the tools: load, the dashboard, `make top-queries`, `make explain`.
3. If you are stuck, open the hints one at a time; they go from general to specific.
4. Fix the code in the lesson folder, run `make up` (`make migrate` is enough for a single migration), then `make check`.
5. Answer the interview questions out loud, then open the answers.

The solution is in the `solution` folder of the lesson. Look there after your own attempt. `make start` takes the lesson back to its start: it creates the database again (Prometheus and Grafana graphs are kept), moves uncommitted files to `git stash` and tells you about it. It does not undo committed changes.

## Commands

In a lesson folder or in `base` the commands work as they are. From the root, add the number: `make up LAB=02`, or `make up LAB=base` for the healthy app. Run the Docker commands from the right column in the lesson folder.

| `make` | What it does | Docker command |
|---|---|---|
| `make labs` | the lessons and what is running now | |
| `make up` | build, apply migrations, start | `docker compose up -d --wait` |
| `make up-observability` | the same plus Prometheus and Grafana | `docker compose --profile observability up -d --wait` |
| `make down` | stop, keep the data | `docker compose --profile '*' down` |
| `make destroy` | stop and **delete the data** | `docker compose --profile '*' down --volumes` |
| `make ps`, `make logs` | state, API logs | `docker compose --profile '*' ps --all`, `docker compose logs -f api` |
| `make seed` | fill an empty database | `docker compose exec -T db psql -f /sql/seed.sql` |
| `make reset` | **delete the rows** and fill again | `docker compose exec -T db psql -v reset=1 -f /sql/seed.sql` |
| `make start` | return to the start of the lesson, **the database is created again** | |
| `make load` | k6 load, accepts `VUS=5 DURATION=60s` | `docker compose run --rm k6` |
| `make top-queries` | top SQL by total time | `docker compose exec -T db psql -f /sql/top-queries.sql` |
| `make reset-stats` | reset the SQL statistics | `docker compose exec db psql -c 'SELECT pg_stat_statements_reset()'` |
| `make explain USER_ID=1` | query plans of "My orders" | `docker compose run --rm tools node dist/cli/explain.js --user 1` |
| `make psql` | PostgreSQL console | `docker compose exec db psql` |
| `make migration NAME=AddSomething` | create a migration file | see below |
| `make migrate` | apply migrations | `docker compose run --rm migrate` |
| `make migrate-down` | revert the last migration | `docker compose run --rm tools node dist/cli/migrate-down.js` |
| `make check` | check the solution of the lesson | `docker compose run --rm tools node dist/cli/check.js` |
| `make solution`, `make solution-revert` | apply and revert the ready-made solution | |
| `make test`, `make lint` | tests on a separate database, linters and types | see below |

The lesson chooses the data profile. You can set another one explicitly: `make seed PROFILE=small` (10 thousand users, 50 thousand orders), `medium` (100 thousand, 500 thousand) or `full`. Without `make` this is `-v profile=small`, and k6 then needs the number of users: `USERS=10000 docker compose run --rm k6`. The checks and the numbers of a lesson are meant for its own profile.

`make check` first makes sure that the latest code from `api/` is running. The Docker command does not do this: after code changes, run `docker compose up -d --wait` first.

A migration file without `make`:

```bash
docker compose run --rm --user "$(id -u):$(id -g)" \
  -v "$PWD/api/src/migrations:/migrations" \
  tools node node_modules/typeorm/cli.js migration:create /migrations/AddSomething
```

Tests and linters without `make`. The project name depends on the folder, so lessons and copies of the repository do not interfere with each other:

```bash
TEST="docker compose -f compose.test.yml -p sysdes-test-$(pwd | cksum | cut -d ' ' -f 1)"
$TEST run --rm --build api-test
$TEST run --rm --build --no-deps api-lint
$TEST down --volumes --rmi local
```

## Structure

```
base             the healthy app, can be deployed to a server
  api            NestJS: API, migrations, shared checks
  web            Next.js: catalog, product, "My orders"
  db             SQL that fills the database and shows statistics
  load           k6 scenario
  observability  Prometheus and the Grafana dashboard
  blocks         ready-made Redis, load balancer and Toxiproxy for lessons
labs             lessons: README, own copy of api, compose.yml, solution
docs             topic list and the guide for lesson authors
scripts          the logic behind the make commands and the lesson template
```

The browser talks only to web. Next.js passes `/api/*` to the API container inside the Docker network. The API serves its metrics on a separate port, 9464, which is available only inside that network.

| Method | Path | What it does |
|---|---|---|
| GET | `/api/health` | state of the API and the database |
| GET | `/api/products?page=&limit=` | catalog page |
| GET | `/api/products/:id` | product |
| GET | `/api/users/me` | current user |
| GET | `/api/users/orders?limit=&status=` | latest orders with their products |
| POST | `/api/orders` | order: `{"items":[{"productId":1,"quantity":2}]}` |

```bash
curl -H 'X-User-Id: 2' 'http://localhost:3000/api/users/orders?limit=5'
```

The demo users exist in every profile: `1` is heavy (60,000 orders, 20,000 in `medium`, 5,000 in `small`), `2` is ordinary (12 orders), `3` has no orders.

Want to add a lesson? Start with `make new-lab LAB=03 SLUG=n-plus-one` and the [author's guide](docs/lesson-guide.md).

## Deploying to a server

> **Warning.** The `X-User-Id` header is a demo way to switch users, not authentication. Anyone can send any number, see other people's orders and create an order. Keep only demo data on a public server.

You can deploy the healthy app (`base`) or any lesson: the steps are the same, only the folder differs. The server needs Docker and the whole repository, because lessons take their services from `base`.

1. `cd base` or `cd labs/02-indexes`.
2. Copy `.env.example` to `.env` and replace both passwords. The database password is set when the volume is first created: later, editing `.env` alone is not enough.
3. Choose `DB_CPUS`, `DB_MEMORY` and `API_CPUS`. Docker does not start a container that is promised more cores than the server has.
4. `docker compose up -d --wait`. A separate `migrate` container applies the migrations before the API starts.
5. `docker compose exec -T db psql -f /sql/seed.sql`. For a small server, add `-v profile=small`.

**Updating.** `git pull`, then `docker compose up -d --wait` again: the images are built from the new code and new migrations are applied. The site may be unavailable for a short time while the containers are replaced. The `down` command does not delete volumes, `down --volumes` does.

Only `WEB_PORT` is open to the outside. The database, Prometheus and Grafana listen on `127.0.0.1`; you can reach them through an SSH tunnel: `ssh -L 3001:127.0.0.1:3001 user@server`.

**What is missing for a public server:**

- **HTTPS.** Put a reverse proxy with a certificate in front of web, and close `WEB_PORT` with a firewall.
- **Request limits.** Anyone can send `POST /api/orders` nonstop, buy up the stock and fill the disk. You need a limit on the reverse proxy.
- **Backups.** Nothing makes them. For demo data, running `seed` again is enough; for anything else, schedule `pg_dump` and test the restore.
- **Alerts.** There are graphs, but nothing will tell you about a failure.

To check the code in a pipeline, use the same commands as in `make lint` and `make test`.
