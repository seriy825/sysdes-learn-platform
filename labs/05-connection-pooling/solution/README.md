# ⚠️ Spoiler: the solution of lesson 05

Try it yourself first: the lesson README has four hints.

If you have changed files of the lesson, commit them or run `make start` first. It moves them to `git stash`.

```bash
make solution          # applies solution.patch and restarts the app
make check
make solution-revert   # restores the files
```

If a load has just finished, wait about 10 seconds before `make solution` and `make solution-revert`. Otherwise the database may refuse them.

<details>
<summary>The planted problem</summary>

`compose.yml` gives every replica `DB_POOL_SIZE: 50`. Four replicas may open 200 connections, but PostgreSQL accepts 30 in total. A pool opens a new connection whenever all its own are busy, so under load the replicas compete for the last slots and PostgreSQL refuses the rest: `sorry, too many clients already`. Nothing handles this error, so the client gets a 500.

The second half is hidden behind the first one. The pool has no acquire timeout, which is the default of node-postgres. As soon as the pools are small enough, the errors disappear, but when the database stops serving, requests wait without any limit.

</details>

<details>
<summary>The solution in the application</summary>

**1. The pool size comes from a budget** (`compose.yml`). The server has 30 connections, 3 of them are the superuser reserve. We give the API 16 and leave the rest for `psql`, migrations and backups. 16 / 4 replicas = 4 per replica. The pool size and the number of replicas belong together: change both or none. A pool of 5 passes the check too, with exactly 20 connections.

**2. The wait has a limit** (`config.ts`, `data-source-options.ts`). `DB_ACQUIRE_TIMEOUT_MS` is validated like all other settings, and zero is not allowed, because it means "no limit". TypeORM passes it to node-postgres as `connectionTimeoutMillis`. It covers the wait for a free connection of the pool and the opening of a new one. In our runs the p95 of a whole request under load was 0.5-1.2 s, depending on the machine, and no request ran into the limit of 2 s.

**3. The refusal is honest** (`pool-exhausted.filter.ts`). One exception filter turns "no connection" into a 503 with `Retry-After`, for all endpoints. It recognizes only the acquire timeout of the pool and the PostgreSQL code `53300` (too many connections). All other errors keep their status: a broken query is still a 500. The reason goes to the log as a warning. Watch these warnings: the errors no longer show up as 500.

Requests that already hold a connection are not covered: while the database is blocked, 16 of them wait on. We also tried the solution with a `statement_timeout` of 3 s. Then these 16 end with a 500 after 3 s, and the check passes as well.

The filter compares error messages, because node-postgres gives its timeout errors no code. The integration tests in `pool-exhausted.test.ts` exhaust a real pool and fail if an upgrade changes the text.

**Why the half-solutions are not enough**

- Only `max_connections=300`: no errors, but up to 198 connections, and all requests hang when the database is blocked.
- Only a smaller pool: no errors and 16 connections, but the wait is endless.
- A pool of 1: fast enough in this load, but one slow order stops its whole replica.
- Pool and timeout without the filter: the requests end in time, but a 500 tells the client that the server is broken, not that a retry makes sense.
- Fewer replicas: fewer connections, but also less capacity. 2 replicas served 985 requests per second where 4 served about 1,700, and in another, slower session 704 instead of about 1,100.

</details>

<details>
<summary>The variant with PgBouncer</summary>

`pgbouncer.patch` is a second complete solution. `make solution` does not use it. It starts from the same files, so revert `solution.patch` and your own changes first. In the lesson folder:

```bash
git -C ../.. apply labs/05-connection-pooling/solution/pgbouncer.patch
make up
make check

git -C ../.. apply --reverse labs/05-connection-pooling/solution/pgbouncer.patch
make up      # also removes the PgBouncer container
```

While it is applied, do not use `make solution` and `make solution-revert`.

**What it does.** The API connects to PgBouncer, which runs in transaction mode and lends one of 16 PostgreSQL connections to a client only for the time of a transaction. The budget now stands in one place and does not depend on the number of replicas, so each replica may have a pool of 25. Migrations, `make psql` and `make check` still connect to PostgreSQL directly. `DEFAULT_POOL_SIZE` counts per pair of user and database: a second user or database gets 16 more.

**The wait in PgBouncer needs a limit too.** Otherwise the endless queue only moves there: `query_wait_timeout` is 120 s by default. Here it is 2 s. PgBouncer then disconnects the client with the message `query_wait_timeout`, and the filter answers 503 for it as well.

**When to choose it**

- the budget divided by the instances gives a pool that is too small, for example 1;
- the number of instances changes often: autoscaling, rolling deploys, serverless;
- several services share one database.

Otherwise keep the solution in the application. PgBouncer is one more process that has to be monitored, updated and made redundant. In this patch it is a single point of failure: when we stopped its container, every request that needs the database got a 500 until it was back.

**What does not work in transaction mode** ([features](https://www.pgbouncer.org/features.html), checked for PgBouncer 1.26.2)

- `SET` and `RESET` for a session. `SET LOCAL` inside a transaction is fine;
- `LISTEN`. `NOTIFY` works;
- session-level advisory locks. The transaction-level ones, `pg_advisory_xact_lock`, end with the transaction and are safe;
- SQL `PREPARE` and `DEALLOCATE`. Prepared statements at the protocol level work while [`max_prepared_statements`](https://www.pgbouncer.org/config.html#max_prepared_statements) is above 0, and it is 200 by default;
- `WITH HOLD` cursors, `LOAD`, and temporary tables that outlive a transaction.

The shop uses none of these. A migration tool may use session locks, which is one more reason to run migrations past PgBouncer.

</details>
