# ⚠️ Spoiler: the solution of lesson 02

Try it yourself first: the lesson README has four hints.

If you have already applied your own migrations, revert them with `make migrate-down` and remove their files, or run `make start`. Otherwise the indexes will be duplicated.

```bash
make solution          # applies solution.patch to the lesson code and runs the migration
make check
make solution-revert   # reverts the migration and restores the files
```

<details>
<summary>Explanation</summary>

```sql
CREATE INDEX ON orders (user_id, created_at DESC, id DESC);
CREATE INDEX ON order_items (order_id);
```

**orders.** `user_id` is compared for equality, so it comes first. Then the columns from `ORDER BY` in the same order. The database finds where the user's entries begin, reads 20 in a row and stops. There is no `Sort` node in the plan.

**order_items.** The items are looked up by `order_id`. It is a foreign key, and PostgreSQL does not create an index on it.

Size: 193 MB and 210 MB, with tables of 1226 MB. The build took about 7 seconds, and during all that time writes to the table being indexed wait. On a live service, use `CREATE INDEX CONCURRENTLY`.

**Other correct variants**

- `orders (user_id, created_at)`: 150 MB instead of 193. A B-tree can be read in both directions, so `DESC` is not required. The database sorts orders with the same time itself (`Incremental Sort`). It passes the check.
- `order_items (order_id, product_id) INCLUDE (quantity, unit_price_cents)`: it passes the check, but takes 580 MB instead of 210 and was not noticeably faster in our measurement.

**Why `orders (user_id)` is not enough.** For a user with 60,000 orders the database reads and sorts all 60,000 rows to get twenty.

</details>
