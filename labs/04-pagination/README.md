# 04. Pagination: offset vs keyset (cursor)

This lesson starts from the healthy shop.

## Symptom

The catalog shows the newest products first, 24 per page, and has page numbers. It holds 500,000 products. We measured `GET /api/products?page=N`:

| Page | One request, median | p95, 5 parallel requests |
|---|---|---|
| 1 | 17.6 ms | 104 ms |
| 100 | 16.6 ms | 102 ms |
| 5000 | 16.5 ms | 159 ms |
| 10000 | 26.2 ms | 188 ms |
| 20834, the last one | 40.0 ms | 287 ms |

Conditions: 21 single requests, then 10 s of load without pauses for every page; database limited to 2 CPU and 2 GB, API to 1 CPU, a machine with 4 CPU, all data in the database cache. Your numbers will differ, but the last page should be clearly slower than the first one. Notice that page 1 is not fast either: it returns 24 rows.

This is a simulation of scale: a base of 10,000 users and 50,000 orders with a catalog made large on purpose. Products come in supplier imports, and all products of one import have the same `created_at`.

The index for this order, `products (created_at DESC, id DESC)`, **already exists**. Lesson 02 was about missing indexes, this one is not. There are no artificial delays, and the PostgreSQL planner settings are the defaults.

### Run it

```bash
cd labs/04-pagination
make up
make seed      # 5 s on our machine
make load      # p95 of the first page and of deep pages; try VUS=20 too
```

Run all the commands below in this folder. With 5 virtual users that pause between requests we got a p95 of 26 ms for the first page and 54 ms for deep pages; with `VUS=20` it was 205 and 332 ms.

### See it in the browser

1. Open http://localhost:3000. The time of the API response is above the products. Compare the first page and "Last page". Reload a few times, one request can be an exception.
2. Go back to page 1 and remember the last five products. Now a supplier import arrives:

   ```bash
   docker compose exec -T db psql -f /lesson/new-products.sql
   ```

3. Do not reload, press "Next". The page begins with the five products that you have just seen.

If products were deleted instead, the next page would silently skip some.

## Task

Make every page of the catalog fast, at any depth, and make the feed stable while products come and go. Page numbers cannot give you this, so the contract of the API changes:

- `GET /api/products?limit=&cursor=` returns `{ items, nextCursor }`. `limit` stays 1 to 100, 24 by default.
- Without `cursor` the answer is the start of the feed. `nextCursor` is a string that the client does not look into, or `null` when nothing comes after this page. The client sends it back unchanged (URL-encoded) as `cursor`. It works with a different `limit` too.
- The order stays newest first, and products with the same time go by `id`, descending. Whoever follows the cursors gets every product exactly once, even if products are added or deleted on the way. Products added during the walk may be missing from it.
- The products in `items` keep their fields and values: `id`, `name`, `description`, `priceCents`, `stock` and `createdAt`.
- An invalid cursor gives 400, never 500. This includes a cursor that can be decoded but holds nonsense: a wrong type, an impossible date, an `id` too large for `bigint`, or the parameter given twice.
- `page` and `total` may go. More fields in the response are allowed.

Work in two steps:

1. **API**, in `api/src/products`. After a change run `make up`, then `make check`. The check looks only at the API. The catalog in the browser may be broken until step 2.
2. **Web**, in `web/src/app/(catalogue)/page.tsx` and `web/src/lib/types.ts`. The catalog needs a "Next" link and a link back to the start. The page numbers and the jump to the last page go away: this is the price of the solution. The Back button of the browser still works, because the cursor is in the address.

Here the web app is the only client, so you may break the old contract. With other clients you would keep `page` working next to `cursor`, announce its end and watch who still uses it. See "At work".

The test `pages through products, newest first` in `api/test/api.test.ts` describes page numbers and will fail after your change. Replace it with tests of the new contract.

## Acceptance criteria

`make check` tests the behavior, not your code. It understands page numbers and cursors:

- p95 is at most 40 ms with 5 parallel requests, separately for the first page and for deep pages from 10% to the end of the feed;
- for 24 products of a deep page the database reads no more than 500 pages of 8 KB;
- the feed from start to end, by 100, returns every product once in the right order and ends with `nextCursor: null`, within 60 s;
- the products in `items` have the same fields as before, with the values from the database;
- products added between two pages cause no repeats, products deleted between two pages cause no gaps;
- an invalid cursor gives 400;
- creating an order still works.

The check adds a few temporary products and removes them. If you interrupt it, the next run removes the temporary products that are left. An interruption at the very end can also leave the test order behind and one piece missing from the stock; `make reset` restores the data. With a working solution it takes about 35 s, about half of it for the walk through the feed.

## Where to start

Find the most expensive queries first:

```bash
make reset-stats
make load DURATION=30s
make top-queries
```

The report shortens the queries and shows `…` instead of the list after `SELECT`. The whole text is in `make psql`:

```sql
SELECT calls, query FROM pg_stat_statements
WHERE query ILIKE '%products%' ORDER BY total_exec_time DESC LIMIT 2;
```

Then compare the plans of page 1 and of a deep page in `make psql`:

```sql
EXPLAIN (ANALYZE, BUFFERS)
SELECT * FROM products ORDER BY created_at DESC, id DESC LIMIT 24 OFFSET 0;

EXPLAIN (ANALYZE, BUFFERS)
SELECT * FROM products ORDER BY created_at DESC, id DESC LIMIT 24 OFFSET 499968;
```

Is the index used? How many rows does the `Index Scan` node read (`actual ... rows`), and how many does the `Limit` node return? Compare `Buffers`: how many 8 KB pages were read for the same 24 products?

## Hints

<details>
<summary>Hint 1: where to look</summary>

`make top-queries` shows two queries of the catalog. One has `LIMIT` and `OFFSET`. Look at the whole text of both, "Where to start" shows how. What does the other one do, and how much of the table does it need for that? Who uses its result?

</details>

<details>
<summary>Hint 2: what the cause is</summary>

An index is ordered, but it does not know which entry is number 499,968. To skip rows, the database has to go through them. And a number of rows to skip is right only as long as nobody changes what is above.

What does the client already have on the screen that names its place in the feed?

</details>

<details>
<summary>Hint 3: products are lost</summary>

Take two neighbouring pages and look at `created_at` of their products in `make psql`. How many products share one value? A place in the feed needs everything that the feed is sorted by.

If you already remember both columns and still lose products, compare `created_at` in `make psql` with the one in the JSON of the API. How many digits does each have after the second?

</details>

<details>
<summary>Hint 4: every product is there, but it is still slow</summary>

Look at the plan of a page in the **middle** of the feed, for example after 240,000 products. Is your condition in `Index Cond` or in `Filter`? A filter checks rows that were already read. PostgreSQL can compare several columns at once as one value: look for "row constructor comparison" in its documentation.

</details>

<details>
<summary>Hint 5: how to know that this is the last page</summary>

You do not have to count the products for that. What if you ask the database for one row more than you show?

</details>

## What to think about next

<details>
<summary>Open when the check has passed: there are answers here</summary>

1. **"Previous" and a jump to a page.** Previous is the same query in the other direction: the condition with `>`, the order ascending, then the page reversed. The same index works, because a B-tree can be read both ways. A jump to page 5000 is not possible, there is nothing to start from. Often people do not need a page number but a date or a filter: "products from May" is a position, and an index finds it at once.
2. **Is an exact total needed?** Counting 500,000 rows took about 30 ms of the database here, on every request. Alternatives: an estimate from `pg_class.reltuples`, which `VACUUM` and `ANALYZE` update; a counter that you maintain, and then every insert and delete has to update it; "more than 1,000", where the count stops at a limit. An estimate for a filtered list has to come from the planner, and it can be far off.
3. **Filters and other orders.** A cursor belongs to one order. For "cheapest first" the cursor holds the price and the `id`, and it needs the index `(price_cents, id)`. A filter by category needs `(category_id, created_at DESC, id DESC)`. Every combination that must be fast costs one more index. What should the API do with a cursor made for a different order or filter?
4. **An order by a value that changes.** Sort by stock or by rating, and a product can move past the reader between two pages: it is seen twice or never. The cursor cannot fix that. Either accept it, or walk through a snapshot, for example a saved list of ids.
5. **Signing and versioning.** Our cursor is only encoded, anyone can read and change it. For a public catalog this is harmless, because the content is checked. When a cursor holds something private or something that you must be able to trust, sign or encrypt it. A version number inside lets you change the format later and still answer old cursors in a sensible way.

</details>

## Measurements

<details>
<summary>Open after your own attempt: a comparison of the variants</summary>

p95 in ms with 5 parallel requests, 10 s of load for every page, through the API. The cursors came from a walk by 100, so these pages start up to 100 products earlier than the numbered ones:

| Variant | Page 1 | 100 | 5000 | 10000 | 20834 (last) |
|---|---|---|---|---|---|
| `OFFSET` and `COUNT(*)`, the start | 104 | 102 | 159 | 188 | 287 |
| `OFFSET` without the count | 6 | 5 | 57 | 87 | 172 |
| deferred join: `OFFSET` over ids only, no count | 5 | 4 | 61 | 84 | 172 |
| keyset, condition with `OR` | 5 | 6 | 64 | 99 | 6 |
| keyset, row comparison | 7 | 6 | 6 | 5 | 5 |

One request, median in ms:

| Variant | Page 1 | 100 | 5000 | 10000 | 20834 (last) |
|---|---|---|---|---|---|
| `OFFSET` and `COUNT(*)`, the start | 17.6 | 16.6 | 16.5 | 26.2 | 40.0 |
| `OFFSET` without the count | 1.2 | 1.4 | 12.8 | 19.8 | 38.0 |
| deferred join | 1.7 | 1.7 | 10.4 | 20.6 | 39.5 |
| keyset, condition with `OR` | 1.1 | 1.5 | 13.1 | 26.4 | 1.9 |
| keyset, row comparison | 1.5 | 1.6 | 1.5 | 1.5 | 1.5 |

Pages of 8 KB that the database reads for the query of the page, from `EXPLAIN (ANALYZE, BUFFERS)`. The count reads 6,868 more, on every page. The last column skips 499,968 products, so that a full page is left:

| Variant | Page 1 | 100 | 5000 | 10000 | 20834 (last) |
|---|---|---|---|---|---|
| `OFFSET` | 5 | 55 | 2,592 | 5,170 | 10,918 |
| deferred join | 106 | 124 | 1,100 | 2,083 | 4,222 |
| keyset, condition with `OR` | 4 | 55 | 2,592 | 5,170 | 11 |
| keyset, row comparison | 4 | 4 | 4 | 5 | 5 |

- At the start the count and the page run at the same time, so a single request takes as long as the slower of the two. That is why page 5000 is not slower than page 1 until there is load.
- The deferred join reads fewer pages, but goes through just as many index entries. In our table with short rows it was not faster.
- The form with `OR` is slow in the middle and fast at the end. Near the end PostgreSQL expects few rows, collects them with a bitmap scan and sorts them. If you test only the first and the last page, you will not notice the problem.

`make load VUS=20`: the p95 of deep pages went from 332 to 2.8 ms, of the first page from 205 to 2.6 ms.

</details>

## Interview questions

<details>
<summary>1. Design a pagination API for a feed.</summary>

Start with questions: what is the order, does the feed change while people read it, does anyone need page numbers or a total, who are the clients? For a feed that grows at the top: `GET /feed?limit=&cursor=`, the answer has `items` and `nextCursor`. The cursor holds the sort key of the last item together with a unique column, it is opaque to the client and is validated. The query compares both columns at once, takes `limit + 1` rows and has an index in the same order. The maximum of `limit` is fixed. Name the price: no jump to a page, no total, one order per index.

</details>

<details>
<summary>2. There is an index for the sort order. Why is a deep OFFSET still slow?</summary>

The index removes the sort, not the skipping. The database walks through all the skipped entries and throws them away, so the work grows with the depth. A condition on the sort key starts at the right place in the index, and the work depends only on the size of the page.

</details>

<details>
<summary>3. The product manager wants "Page 1 of 20,834" with an exact total. What do you say?</summary>

Ask what the number is for. Nobody reads page 20,834, and the exact total is out of date a moment later. An exact `COUNT(*)` has to go through all matching rows on every request. Offer an estimate, "more than 1,000", or a counter that is updated in the background or together with the data. If the exact number really matters, count it separately, not on every page.

</details>

<details>
<summary>4. Why is a cursor with created_at alone not enough?</summary>

Several rows can have the same time, for example rows of one import or one transaction. With `<` the rest of the group is skipped, with `<=` it is repeated. A unique column at the end makes every place in the feed distinct. The value also has to keep its full precision: `timestamptz` stores microseconds, a JavaScript `Date` milliseconds.

</details>

<details>
<summary>5. What happens to the cursor if the last seen product is deleted?</summary>

Nothing, if the cursor holds the values of the sort key: the condition "after this place" does not need the row. If the cursor holds only the `id` and the server looks up its position, the place is lost together with the row.

</details>

## At work

- **Exports and background jobs.** Walk through a large table by its key in portions. With `OFFSET` every portion is slower than the previous one, and the whole export takes quadratic time.
- **Infinite scroll.** The best place for a cursor: people only go forward, and nobody misses page numbers.
- **Changing a public API from `page` to `cursor`.** Add `cursor` next to `page`, return `nextCursor` in both cases, and move your own clients first. Limit the depth of `page`, announce the date when it ends, and watch in the metrics who still uses it. Only then remove it.
- Before you promise a total or page numbers in a design, check what they cost on the largest customer.

When `OFFSET` is **fine**:

- a small table, for example an admin list of a few thousand rows with page numbers;
- the depth is limited, and nobody can go beyond the first pages;
- the data does not change while people read it, or an occasional repeat does not matter;
- the order can be anything the user picks, and the lists are short.

## Resources

- [We need tool support for keyset pagination](https://use-the-index-luke.com/no-offset), Use The Index, Luke: why not `OFFSET`
- [Pagination Done the PostgreSQL Way](https://wiki.postgresql.org/images/3/35/Pagination_Done_the_PostgreSQL_Way.pdf), slides by Markus Winand
- PostgreSQL documentation:
  - [LIMIT and OFFSET](https://www.postgresql.org/docs/current/queries-limit.html): skipped rows still have to be computed
  - [Row and Array Comparisons](https://www.postgresql.org/docs/current/functions-comparisons.html): how rows are compared, from left to right
  - [Multicolumn Indexes](https://www.postgresql.org/docs/current/indexes-multicolumn.html) and [Indexes and ORDER BY](https://www.postgresql.org/docs/current/indexes-ordering.html)
  - [Combining Multiple Indexes](https://www.postgresql.org/docs/current/indexes-bitmap-scans.html): conditions with `OR`, and why a bitmap scan loses the order
  - [Date/Time Types](https://www.postgresql.org/docs/current/datatype-datetime.html): the resolution of `timestamptz` is 1 microsecond
  - [pg_class](https://www.postgresql.org/docs/current/catalog-pg-class.html): `reltuples` is an estimate
- [Count estimate](https://wiki.postgresql.org/wiki/Count_estimate), PostgreSQL wiki
- [Date](https://developer.mozilla.org/en-US/docs/Web/JavaScript/Reference/Global_Objects/Date), MDN: a JavaScript date holds milliseconds

Ready solution, with spoilers: [solution](solution/README.md).
