# 02. Indexes and query plans

## Symptom

`GET /api/users/orders` takes a long time. It returns only the 20 latest orders, but on the full data profile (5 million orders, 15 million order items) we measured:

| | Ordinary user (12 orders) | Heavy user (60,000 orders) |
|---|---|---|
| one request, median | 699 ms | 711 ms |
| p95, 5 VUs of mixed load | 4241 ms (random users) | 4273 ms |

Conditions: database limited to 2 CPU and 2 GB, API to 1 CPU, a machine with 4 CPU. Your numbers will differ but should be of a similar order. Notice that a user with 12 orders waits as long as a user with 60,000.

The request code has no N+1 and no artificial delays: it runs at most three SQL queries (user check, orders, their products). The PostgreSQL planner settings are the defaults.

## Getting started

```bash
cd labs/02-indexes
make up
make seed      # profile full, 2.5 minutes on our machine
```

Run all the commands below in this folder. If you come from lesson 01, the app is already running.

## Task

Make `GET /api/users/orders` fast for all users without changing the API. Write your solution as a migration:

```bash
make migration NAME=SpeedUpOrders   # creates a file in api/src/migrations
make migrate                        # applies it
make migrate-down                   # reverts the last one
make start                          # returns to the start of the lesson: schema and data
```

In the `up` method, run SQL with `await queryRunner.query('...')`; in `down`, write the opposite action. Do not edit a migration that is already applied: revert it first, then change it. Only `make migrate`, `make up` and `make solution` change the schema: the other commands do not apply new migrations.

## Acceptance criteria

`make check` tests the behavior, not the names of the indexes:

- `orders` and `order_items` are not read in full, neither for the ordinary user nor for the heavy one;
- to get 20 orders of the heavy user, the database reads no more than 2000 pages of 8 KB, both with a filter by status `cancelled` and without it;
- p95 is at most 200 ms with 10 parallel requests, separately for random users and for the heavy user;
- creating an order still works.

At the end, the check shows how much space your indexes take. Think about whether they are worth it.

## Where to start

```bash
make explain USER_ID=2    # ordinary
make explain USER_ID=1    # heavy
make explain USER_ID=1 STATUS=cancelled
```

Read a plan from the inside out. Look at the node type (`Seq Scan`, `Index Scan`, `Bitmap Heap Scan`, `Sort`), at `rows` and `Rows Removed by Filter`, and at `Buffers`: how many 8 KB pages had to be read.

## Hints

<details>
<summary>Hint 1: where to look</summary>

Compare how many rows the database read and how many it returned. Look at both queries, not only at the first one: how much time does each take?

</details>

<details>
<summary>Hint 2: what the cause is</summary>

Both plans contain a `Parallel Seq Scan`: the table is read in full and almost all rows are thrown away. In `make psql`, run `\d orders` and `\d order_items` and see which indexes exist. Do they help with the conditions in `WHERE`?

PostgreSQL creates an index for `PRIMARY KEY` and `UNIQUE` by itself. And for `REFERENCES`?

</details>

<details>
<summary>Hint 3: it is faster, but the check does not pass</summary>

If one of the plans still has a `Seq Scan`, only half is fixed. There are two problem spots, in different tables.

If there is no `Seq Scan` but the heavy user does not pass, find the `Sort` node in that user's plan. How many rows go into it, and how many does the response need?

</details>

<details>
<summary>Hint 4: how to get rid of the sort</summary>

A B-tree stores its entries in order. An index on several columns is ordered by the first one, within it by the second one, and so on. The query filters by equality on one column and sorts by others. In what order should you put them so that the 20 rows you need are next to each other in the index?

</details>

## What to think about next

<details>
<summary>Open when the check has passed: there are answers here</summary>

1. **Column order.** Swap the columns and look at the plan. Why did it change?
2. **Indexes on foreign keys.** Where else does this schema have an FK without an index? Which query would suffer from that? Is this index needed now?
3. **The price of writes.** On the same volume we created and dropped the indexes from the solution twice, and each time inserted 200 thousand rows three times. In `orders`: 3.7 s without indexes (median of six inserts), 6.0-6.1 s right after creating them and 4.5 s on repeats. In `order_items`: 6.7 s, 8.9-9.9 s and 7.3 s. We did not measure why the first insert is more expensive. The likely cause: the pages of a fresh index are almost full and have to be split.
4. **Filter by status.** What happens if a user has 60,000 orders and none with the requested status? How many rows will the database read?
5. **Partial and covering indexes.** A partial index stores only the rows that match a condition, for example `WHERE status = 'new'`. It is smaller and cheaper to write, but it helps only queries with that condition. A covering index uses `INCLUDE` to add the columns the response needs. This makes an `Index Only Scan` possible, without reading the table, but the index grows. Start with a regular index and move to these when a measurement shows a benefit.

</details>

## Measurements

<details>
<summary>Open after your own attempt: a comparison of the variants</summary>

Median of one request, 15 repeats. p95 was measured with `make check`: 10 parallel requests.

| What is fixed | Ordinary, ms | Heavy, ms | p95 random, ms | p95 heavy, ms |
|---|---|---|---|---|
| nothing | 699 | 711 | 11,800 | 11,067 |
| only `orders` | 513 | 519 | 9,069 | 7,206 |
| only `order_items` | 186 | 170 | 2,097 | 2,012 |
| `order_items` and a simple index `orders(user_id)` | 5.7 | 64 | 35 | 489 |
| both spots, with the right column order | 4.6 | 4.8 | 36 | 44 |

The simple index looks like a solution until you check the heavy user. So do not test only with an "average" customer.

After the full fix, the p95 of the route in `make load` dropped from 4241 to 6 ms.

</details>

## Interview questions

<details>
<summary>1. Which index does "my latest orders" need, and why this column order?</summary>

First the column compared for equality, then the sort columns. The entries of one user are then next to each other and already in order: the database reads the first N and stops. If the index starts with the date, the entries of a user are scattered over the whole index.

</details>

<details>
<summary>2. The index exists, but PostgreSQL chooses a Seq Scan. Why?</summary>

The query returns a large share of the table, and a sequential read is cheaper. The table is small. The statistics are out of date and you need `ANALYZE`. The condition does not fit the index: a function on the column, a different type, no condition on the first column. The index is `INVALID`.

</details>

<details>
<summary>3. Does PostgreSQL create an index on a foreign key? When is it needed?</summary>

No, only the referenced side has an index. The referencing column needs one if you search or JOIN by it, and also if rows of the parent table are deleted: on every delete the database looks for references to them.

</details>

<details>
<summary>4. What is the price of an index?</summary>

Every `INSERT` updates all indexes of the table, and an `UPDATE` often does too. An index takes disk space, and memory that the cache needs. `VACUUM` has more work, and restoring from a backup takes longer.

</details>

<details>
<summary>5. How do you add an index in production without stopping writes?</summary>

`CREATE INDEX CONCURRENTLY`. A regular `CREATE INDEX` blocks writes to the table for the whole build. The `CONCURRENTLY` variant takes longer, does not run inside a transaction, and on an error leaves an `INVALID` index that you have to drop. In TypeORM, set `transaction = false` for such a migration.

</details>

## At work

- Start with the query plan on data similar to production. The problem is not visible on an empty test database.
- Check the largest customers separately: they get different plans.
- After adding an index, compare the p95 and the write load.

When an index is **not** needed:

- the table is small and fast to read in full;
- the condition selects most of the rows;
- the table is written to a lot, while the query is rare and can wait;
- there is already an index that starts with the same columns;
- "just in case", without a query that it helps.

## Resources

- [Multicolumn Indexes](https://www.postgresql.org/docs/current/indexes-multicolumn.html), PostgreSQL documentation: column order and skip scan
- [Using EXPLAIN](https://www.postgresql.org/docs/current/using-explain.html), PostgreSQL documentation: how to read a plan
- [Partial Indexes](https://www.postgresql.org/docs/current/indexes-partial.html) and [Covering Indexes](https://www.postgresql.org/docs/current/indexes-index-only-scans.html), PostgreSQL documentation
- [Use The Index, Luke](https://use-the-index-luke.com/): a book about indexes for developers

Ready solution, with spoilers: [solution](solution/README.md).
