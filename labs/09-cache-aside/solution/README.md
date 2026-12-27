# ⚠️ Spoiler: the solution of lesson 09

Try it yourself first: the lesson README has five hints.

If you have already changed the code, run `make start` first. It moves your changes to `git stash`, creates the database again and removes the cached pages.

```bash
make solution          # applies solution.patch to the lesson code and starts it
make check
make solution-revert   # restores the files
```

<details>
<summary>Explanation</summary>

## The planted problem

`GET /api/products/:id` runs two SQL statements for every view. The second one, "Bought together", reads all orders with this product and counts the other products in them: about 4,700 pages of 8 KB for product 1. Its indexes are right. The problem is that the same answer is calculated again and again, 260 times per second, until the database has no CPU left.

## The solution

The whole page is cached in Redis under `product-page:<id>` for 60 seconds. All of it is in `api/src/products/product-page-cache.ts`, with two methods:

- `getOrLoad(id, load)` returns the cached page, or calls `load` and stores the result;
- `invalidate(ids)` deletes the pages of these products. `ProductsService.changePrice` and `OrdersService.create` call it **after the commit**, only for the products they changed. An order that was rolled back deletes nothing.

Checkout does not use the cache: it reads price and stock from PostgreSQL in its transaction, as before.

**The race.** A key holds either a page or a *ticket* of a load in progress:

1. A view finds nothing and puts a random ticket under the key: `SET key loading:<uuid> EX 10 NX GET`. If another view was faster, it gets that ticket and uses it.
2. It reads the database.
3. It replaces the ticket with the page, only if the ticket is still there: `SET key <page> EX 60 IFEQ loading:<uuid>`. Redis compares and stores in one step.

A writer commits and then runs a plain `DEL key`. This removes the page, and it also removes the ticket. A view that started before the delete can no longer store anything. A view that starts after it gets a new ticket and reads the new data, because the commit came first.

If Redis evicts the ticket, the page is not stored, which is safe. This is why the ticket is random and not a counter: a counter that was evicted starts again from the beginning and can repeat a value. `make check` does not evict keys, so it does not catch this mistake. The idea is known as a *lease* from [Scaling Memcache at Facebook](https://www.usenix.org/conference/nsdi13/technical-sessions/presentation/nishtala).

`IFEQ` needs Redis 8.4. In an older version step 3 is a short Lua script: `GET`, compare, `SET`.

**Redis is optional.** When it is down, commands fail at once and pages come from PostgreSQL. When it does not answer, a page or a change waits for at most one timeout of 500 ms: we measured 518 ms for a page and 511 ms for a price change with a paused Redis. Without Redis the shop serves about as many pages as at the start of the lesson (253 per second), so a cache that is down is still a problem under full load. `/api/health` does not depend on Redis.

**What this does not solve.** If the API crashes between the commit and the `DEL`, or Redis does not answer at that moment, the old page stays for up to 60 seconds. A failed `DEL` is written to the log. The checkout still charges the right price. If 60 seconds are too long, shorten the TTL or make the invalidation reliable: store it in the database in the same transaction and retry it (an outbox, lesson 22).

**Metric.** `product_page_cache_reads_total` counts reads by `result`: `hit`, `miss` and `error`. Start `make up-observability` and open Prometheus at http://localhost:9090. The hit ratio:

```
sum(rate(product_page_cache_reads_total{result="hit"}[1m])) / sum(rate(product_page_cache_reads_total[1m]))
```

During one `make check` that started with an empty cache it was 94.9%: 29,656 hits and 1,609 misses, 1,000 of them from opening every page for the first time.

## Other variants

**Also correct: a separate token per product.** The view reads the token before the database, and creates a random one if there is none. The writer sets a new random token and deletes the page in one step, and a page is stored only if the token has not changed. It needs two keys and a Lua script, and works in every version of Redis.

**Right, but expensive: a marker that blocks the cache for a while.** The writer replaces the page with a marker that lives for a fixed time, and no view stores this product while the marker is there. Old data stays out only if no load takes longer than the marker lives, and until it expires every view of the changed product goes to the database. The pages are right, so `make check` judges only the price. It grows with the life of the marker, and some length is always at the limit, whatever the limit is. Here the limit is 0.3 SQL statements per view:

| Marker | SQL per view | Failed runs |
|---|---|---|
| 200 ms | 0.14-0.19 | 0 of 3 |
| 1 s | 0.25-0.37 | 9 of 10 |
| 3 s | 0.43-0.50 | 3 of 3 |

These figures depend on the speed of the machine: on another one, about half as fast, the marker of 1 s failed 4 of 10 runs. The solution costs 0.05 with an empty cache at the start.

**Not enough: deleting twice**, the second time after a delay.

- If the writer answers after the first delete, customers see the old page until the second one. The check failed with a delay of 20, 40, 100, 200 and 500 ms.
- If the writer waits for the second delete before it answers, every write takes longer, and a load that is slower than the delay still stores an old page after it. The check failed in three of three runs with a delay of 5 ms. With 20 ms it passed in some runs and failed in others: a page takes about that long to load when several views load it at once, so it is luck which of the two finishes first. A longer delay only makes the failure rarer, and a busier database makes it more frequent again.

</details>
