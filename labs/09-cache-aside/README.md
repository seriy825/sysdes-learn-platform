# 09. Caching: cache-aside and invalidation

This lesson starts from the healthy shop.

## Symptom

The product page is the most viewed page of the shop, and it does not keep up. We loaded `GET /api/products/:id` with 10 VUs for 60 seconds:

| p50 | p95 | Pages per second | CPU of the database |
|---|---|---|---|
| 16.8 ms | 88 ms | 260 | 100% of its limit |

Almost all of the time goes into one query: the block "Bought together", four products that are most often in the same orders. Its indexes are already right, no table is read in full.

There was an attempt to fix this. For a while the shop kept finished pages for a minute, and customers complained: the page showed one price and the order was charged with another. The attempt was removed. So the pages must be fast **and** right.

Conditions: profile `medium` (500 thousand orders, 1.5 million order items), API limited to 1 CPU, a machine with 4 CPU. Your numbers will differ but should be of a similar order.

What is simulated:

- the database is limited to 1 CPU, so that it reaches its limit under a load that one laptop can create;
- the load goes to the 1,000 most popular products by Zipf's law with exponent 1: product 2 gets half the views of product 1, product 3 a third, and so on.

The lesson takes the product page and not the list on the home page, because one page belongs to one product, so it is clear what to remove after a change. A cached list is harder: one price is shown on several list pages with different `limit` values, and all of them would have to be found and removed.

## Task

Make the product page fast without showing old data. The response of the API stays the same.

Redis is already part of the project, so you can work on the strategy and not on the plumbing. `api/src/redis/redis.module.ts` provides a connected [ioredis](https://github.com/redis/ioredis) client that you can inject as `Redis`. When Redis is down or slow, its commands reject quickly. Nothing uses the client yet.

`PATCH /api/products/:id` with `{ "priceCents": 1250 }` changes a price. The course has no authentication, so anyone can call it.

Before you write code, find every place that changes what a product page shows.

## Acceptance criteria

`make check` looks only at the API and at the number of SQL statements. It never looks into Redis or at your code.

1. p95 of the popular pages is at most 30 ms with 10 parallel requests, after every page was opened once.
2. While 1% of the requests change prices of popular products, one page view costs at most 0.3 SQL statements on average. Without a cache it costs 2.
3. The first view after a price change shows the new price.
4. The first view after an order shows the new stock.
5. When a change overlaps with views of the same product, the page is right after all of them have finished. This is tested on a popular product and on products that nobody has opened before, so that their pages are not in the cache yet. The new products get one view or two at the same time.
6. Creating an order still works.
7. The response is the same as before. Every field of all 1,000 popular pages matches the database, on the first and on the second view.

At the start only 1 and 2 fail. Criteria 3, 4, 5 and 7 are green because every page comes straight from the database. **Expect some of them to turn red after your first cache.** That is the real subject of this lesson.

The check takes about half a minute. It changes prices, places orders and puts everything back. If your cache does not notice changes yet, pages may show the prices of the check until they expire. Empty the cache before you run the check again, otherwise criterion 7 finds these old pages.

If you stop the check with Ctrl+C, it cannot put anything back, and the next run takes the changed prices for the original ones. Repair it with:

```bash
make reset
docker compose exec cache redis-cli FLUSHALL
```

## Where to start

```bash
cd labs/09-cache-aside
make up
make seed      # profile medium, about 20 seconds on our machine
make check
```

Look at the load and at the queries behind it:

```bash
make reset-stats
make load VUS=10
make top-queries
```

The endpoint is in `api/src/products/products.service.ts`. After a code change run `make up`, then `make check`.

To look into Redis:

```bash
docker compose exec cache redis-cli --scan          # names of the keys
docker compose exec cache redis-cli INFO stats      # keyspace_hits, keyspace_misses, evicted_keys
docker compose exec cache redis-cli FLUSHALL        # empty it
```

**Cached pages survive `make reset`**: it fills only the database again, and Redis does not know about it. The same is true when you change data in `make psql`. Run `FLUSHALL` after both. `make start` and `make down` remove the Redis container, and its data with it.

## Hints

<details>
<summary>Hint 1: which number to look at</summary>

In `make top-queries`, compare `calls` with `mean`. The query takes about as long as reading that many order items has to take. How many different answers does it give in a minute, and how many times is it asked?

</details>

<details>
<summary>Hint 2: old prices or old stock</summary>

A page in the cache is a copy, and somebody has to remove it when the original changes. The price has one writer. Search the code for everything else that writes to `products`: what does `POST /api/orders` change?

One order can hold several products.

</details>

<details>
<summary>Hint 3: pages are right, but criterion 2 fails</summary>

If one view still costs about one statement, part of the page is still read from the database every time.

If a view is almost free without price changes and expensive with them, count how many pages you remove when one price changes. How many of them were wrong?

If only the page of the changed product is removed and criterion 2 still fails, look at how long this page stays out of the cache. A rule like "do not cache this product for a second after a change" keeps old data out, but the changed products are the popular ones, and in that second every view of them goes to the database.

</details>

<details>
<summary>Hint 4: only criterion 5 fails</summary>

First check the order of the steps. If you remove the page before the transaction is committed, a view in between reads the old row and puts it back.

If you remove it after the commit, there is one case left:

| View | Price change |
|---|---|
| finds nothing in the cache | |
| reads the old price from the database | |
| | commits the new price |
| | removes the page from the cache |
| stores the page with the old price | |

Nobody will remove this page until it expires. Changing the page inside the cache instead of removing it does not help: at that moment there is no page to change yet.

</details>

<details>
<summary>Hint 5: how to close the last case</summary>

The view must not store its page if the product has changed since the view started to read. So before it reads the database, it needs something to remember, and the writer needs a way to make that thing invalid. Comparing and storing must be one atomic step in Redis: look at the options of [`SET`](https://redis.io/docs/latest/commands/set/), or write a short Lua script.

What happens to your scheme if Redis evicts a key in the middle?

</details>

## What to think about next

<details>
<summary>Open when the check has passed: there are answers here</summary>

1. **Stampede.** A page of the most popular product expires or is removed. Until the first view has loaded it again, every other view of it also goes to the database. With a slow query and many views this can stop the database. Lesson 10 is about this.
2. **Redis is down.** Stop it with `docker compose stop cache` and run `make load VUS=10`. Do the pages still open? How many pages per second does the database serve without the cache? If your normal load is higher than that, the cache is not just an optimization any more: the shop cannot live without it.
3. **The lost invalidation.** The price is committed, and then the API crashes before it removes the page, or Redis does not answer. How long does the old price stay? This is what the TTL is for: it does not make pages right, it limits how long they can be wrong.
4. **Eviction.** Redis here has `maxmemory` 128 MB and the policy `allkeys-lru`: when the memory is full, it removes the keys that were not used for the longest time. This fits a cache, because every key can be created again and popular pages stay. A queue or sessions need `noeviction`, so they need another Redis.
5. **Several copies.** What changes if you keep pages in the memory of the API process and run three API containers? Who removes the page in the other two?

</details>

## Measurements

<details>
<summary>Open after your own attempt: a comparison of the variants</summary>

`make load VUS=10`, 60 seconds:

| | p50 | p95 | Pages per second |
|---|---|---|---|
| start | 16.8 ms | 88.3 ms | 260 |
| solution | 1.6 ms | 3.6 ms | 4514 |

`make check`: p95 and SQL are medians of all runs. "Old pages" is the number of rounds of criterion 5 that left an old page behind, the lowest and the highest of all runs. Each cell stands for 20 rounds. "Popular" is the popular product, "new" are the products that nobody had opened before: 10 rounds with one view and 10 with two at the same time.

| Variant | Runs | p95 | SQL per view | Popular: price | Popular: order | New: price | New: order | Fails |
|---|---|---|---|---|---|---|---|---|
| no cache | 1 | 83.2 ms | 2.01 | 0 | 0 | 0 | 0 | 1, 2 |
| only "Bought together" is cached | 1 | 13.4 ms | 1.01 | 0 | 0 | 0 | 0 | 2 |
| page with a TTL, nothing removes it | 3 | 4.2 ms | 0.01 | 20 | 20 | 18 | 20 | 3, 4, 5 |
| removed on `PATCH` only | 3 | 4.7 ms | 0.04 | 16-18 | 20 | 12-13 | 19-20 | 4, 5 |
| removed by both writers, before the commit | 3 | 4.0 ms | 0.04 | 17-19 | 11-14 | 18 | 18-20 | 5 |
| removed by both writers, after the commit | 3 | 4.7 ms | 0.04 | 16-19 | 5-10 | 10-15 | 7-9 | 5 |
| the same, and once more 20 to 500 ms after the answer | 5 | 4.5 ms | 0.06 | 12-18 | 3-7 | 10-19 | 4-11 | 5 |
| both writers change the page inside the cache | 10 | 4.0 ms | 0.02 | 0 | 0 | 7-16 | 5-10 | 5 |
| the same, and a page is cached only from its second view | 10 | 4.0 ms | 0.02 | 0 | 0 | 3-6 | 1-6 | 5 |
| the whole cache is emptied on every change | 1 | 4.9 ms | 1.36 | 0 | 0 | 0 | 0 | 2 |
| solution | 10 | 3.8 ms | 0.05 | 0 | 0 | 0 | 0 | none |

Every variant failed the same criteria in all its runs. Changing the page inside the cache looks right as long as the page is there. A view that is loading the page for the first time still stores the old one.

**What the check does not test:** the check tries 20 changes of each kind on one popular product, and 20 of each kind on products that nobody has opened. A green result means that these changes did not leave an old page behind. It does not mean that the design has no race. Rules that treat some products differently, or races that show only after pages have expired, can stay unnoticed. So do not stop at the green check: explain step by step why your cache can never store an old page.

Two changes of one product at the same moment are not tested either. If the writer loads the new page and puts it into the cache instead of removing the old one, two writers can store their pages in the wrong order. This variant failed the check in only 3 of 13 runs.

**Another index does not help.** With an index on `order_items (order_id, product_id)`, so that the query does not read the table at all, `make load VUS=10 DURATION=15s` gave 289 and 308 pages per second instead of 262 and 264.

**Caching only "Bought together"** is a sound design in real life. It removes the expensive query, the price and the stock are always fresh, and there is almost nothing to invalidate. If one cheap query per view is fine for you, choose it. Here it fails criterion 2 on purpose: every view still needs the database, so the load on it grows with every visitor, and you would not meet the harder problem.

</details>

## Interview questions

<details>
<summary>1. How do you invalidate the cache when a price changes?</summary>

Write to the database, commit, then delete the key of that product. Delete it and do not write the new value: two parallel changes could write in the wrong order, while deleting twice does no harm. The next view loads the page again.

Then name what is left. A view that read the old price before the commit can store it after the delete: use a lease or a version, so that such a store is refused. The delete itself can be lost: a TTL limits the damage. If that is not enough, send invalidations through an outbox or from the database log, so that they are retried.

</details>

<details>
<summary>2. Why delete the key after the commit and not before?</summary>

Between the delete and the commit another request finds nothing, reads the old row, because it cannot see uncommitted data, and stores it. After the commit nobody deletes it. Deleting inside the transaction has the same problem, and a rollback then throws away a good page for nothing.

</details>

<details>
<summary>3. If you invalidate on every change, why do you still need a TTL?</summary>

Invalidations get lost: a crash after the commit, a network error, a script that changes the data with SQL, a new code path that forgot about the cache. The TTL is the upper bound for how long this can stay unnoticed. It also removes pages that nobody opens.

</details>

<details>
<summary>4. How do cache-aside, write-through and write-behind differ?</summary>

Cache-aside: the application reads the cache, on a miss reads the database and fills the cache. Only requested data is cached; the first view is slow, and the data may be stale.

Write-through: every write goes to the cache, and the cache writes to the database before it answers. Reads after writes are fast and fresh, writes are slower, and data that nobody reads is cached too.

Write-behind: the cache answers at once and writes to the database later. Writes are fast, but they are lost if the cache fails before that. Not for orders and money.

</details>

<details>
<summary>5. The hit ratio is 60%. What do you check?</summary>

Is the key too specific, for example does it include a parameter that does not change the answer? Is the TTL short compared with the time between two views? Does one change remove too many keys? Does Redis evict keys because the memory is too small (`evicted_keys`)? And maybe the reads simply do not repeat: then a cache is the wrong tool.

</details>

## At work

Cache data that is read much more often than it changes, that is expensive to get, and that may be slightly old in the worst case. Decide first how old it may be, and write that down.

When **not** to cache:

- **price and stock at checkout.** An order must read them from the database in its own transaction. A page may be a second old, a payment may not;
- **a missing index.** A cache hides a slow query until the first miss. Fix the query first (lesson 02), then measure again;
- **reads that rarely repeat**, for example the order history of one user or free-text search: you pay for the cache and still go to the database;
- **data that changes about as often as it is read**;
- when the database is not busy. A cache adds one more service that can fail and one more copy that can be wrong.

After you add a cache, watch the hit ratio, the errors of the cache and the load on the database. Test what happens when the cache is empty and when it is down.

## Resources

- [Redis cache-aside with Node.js](https://redis.io/docs/latest/develop/use-cases/cache-aside/nodejs/), Redis documentation: the pattern, TTL, delete instead of update. It uses another client, node-redis
- [SET](https://redis.io/docs/latest/commands/set/), Redis documentation: `EX`, `NX`, `GET`, and `IFEQ` since Redis 8.4
- [Key eviction](https://redis.io/docs/latest/develop/reference/eviction/), Redis documentation: `maxmemory`, the policies, how to calculate the hit ratio
- [Scaling Memcache at Facebook](https://www.usenix.org/conference/nsdi13/technical-sessions/presentation/nishtala), NSDI 2013: why to delete and not to update, and leases against old values
- [Read Committed](https://www.postgresql.org/docs/18/transaction-iso.html), PostgreSQL documentation: a query sees only what was committed before it began
- [pg_stat_statements](https://www.postgresql.org/docs/18/pgstatstatements.html), PostgreSQL documentation: where `make top-queries` and the check take the number of statements from
- [System Design Primer](https://github.com/donnemartin/system-design-primer): cache-aside, write-through, write-behind compared

Ready solution, with spoilers: [solution](solution/README.md).
