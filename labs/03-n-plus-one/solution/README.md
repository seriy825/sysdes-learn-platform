# ⚠️ Spoiler: the solution of lesson 03

Try it yourself first: the lesson README has five hints.

If you have already changed the code, commit it or run `make start`, which moves your changes to `git stash`. Otherwise the patch may not fit.

```bash
make solution          # applies solution.patch to the lesson code and restarts the app
make check
make solution-revert   # restores the files
```

<details>
<summary>Explanation</summary>

**The planted problem.** `OrdersService.latest` ran one statement for the orders, then in a loop one statement for the items of each order, and in a nested loop one statement for the product of each item. For the 20 latest orders of the heavy user that is 1 user + 1 list of orders + 20 lists of items + 54 products = 76 statements.

**Why it was slow.** The statements went one after another, and each paid for the way to the database and back. The delay of 2 ms added 200 ms to the request: 268 ms with it, 68 ms without it. The other 68 ms are the work around the statements: the ORM builds the SQL and creates objects, the driver sends and parses, the database looks up a few rows. This part does not go away in a faster network. It also takes CPU, and under load CPU is what runs out: with 10 parallel requests the API used almost its whole core and answered 34 requests per second to the heavy user, and after the fix 492.

**The solution.** Three statements for any number of orders: the user, the orders, and the items joined with their products.

```sql
SELECT ... FROM order_items AS i
JOIN products AS p ON p.id = i.product_id
WHERE i.order_id = ANY($1)
ORDER BY i.order_id, i.id
```

The API collects the ids of the orders, asks once and puts the rows back to their orders with a `Map`. No migration is needed: the index on `order_items (order_id)` was already there. The test that expects the same number of statements for 1 and for 20 orders is back in `api/test/api.test.ts`.

**Why `Promise.all` is not a fix.** One request on an idle system drops from 268 to 44 ms, but there are still 76 statements. With 10 parallel requests p95 is 354 ms, the same as at the start (353 ms). It also harms the neighbors. One request can now take all 10 connections of the pool. We sent `GET /api/users/me` one at a time next to 3 parallel requests of the heavy user:

| | Median, ms | p95, ms |
|---|---|---|
| start | 5.4 | 6.6 |
| `Promise.all` | 23.9 | 47.3 |
| solution | 4.4 | 6.2 |

A bigger pool does not remove the work either. With `Promise.all` and `DB_POOL_SIZE=50` the p95 of the heavy user is 173 ms with 5 parallel requests and 296 ms with 10, and the p95 of `GET /api/users/me` in the same test rises to 66 ms.

**Why not one big JOIN.** `orders JOIN order_items JOIN products ... LIMIT 20` counts joined rows, not orders. The heavy user then gets 9 orders instead of 20, very quickly, and only the check of the response notices it. A correct JOIN limits the orders in a subquery first. It still repeats the columns of the order in every row, and a second collection, for example payments, would multiply the rows.

**Other correct variants**

All of them pass the check. Heavy user, `limit=20`, the same conditions as in the lesson README:

| Variant | Statements | One request, ms | p95, 5 parallel, ms | p95, 10 parallel, ms |
|---|---|---|---|---|
| this solution | 3 | 15 | 17 | 42 |
| orders, items with `IN`, products with `IN` | 4 | 18 | 38 | 77 |
| JOIN on a subquery with `LIMIT` | 2 | 11 | 15 | 29 |
| items as JSON: `json_agg` in the same statement | 2 | 11 | 14 | 22 |
| TypeORM `relations`, `relationLoadStrategy: 'join'` | 3 | 17 | 42 | 93 |
| TypeORM `relations`, `relationLoadStrategy: 'query'` | 5 | 27 | 90 | 165 |

- The statements written in plain SQL skip the ORM objects, so they need less CPU in the API. The price is SQL that you maintain by hand.
- The `relations` variants need the relations described in the entities. They are the shortest code, and here the most expensive for the API. The number of statements is not the whole cost.
- With TypeORM 1.1.4, do not add `items: { id: 'ASC' }` to `order` together with `take`. In our test, `'join'` then returned 9 orders instead of 20, and `'query'` failed with an SQL error. Sort the items in the code after loading.

**Not enough**

| Variant | Statements | One request, ms | p95, 5 parallel, ms |
|---|---|---|---|
| items in one statement, products one by one | 57 | 194 | 235 |
| for each order: its items, then its products with `IN` | 42 | 150 | 189 |

</details>
