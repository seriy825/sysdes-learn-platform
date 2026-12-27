# ⚠️ Spoiler: the solution of lesson 06

Try it yourself first: the lesson README has five hints.

```bash
make solution          # applies solution.patch to the lesson code and restarts the app
make check
make solution-revert   # restores the files
```

There is no migration. If you have changed `orders.service.ts` yourself, run `make start` first: it moves your changes to `git stash`.

<details>
<summary>Explanation</summary>

## The planted problem

`create` reads the products without a lock, checks the stock in the app and writes `stock = <what was read> - quantity`. Two orders for the last pieces:

| Step | Order 1 | Order 2 | `stock` in the table |
|---|---|---|---|
| 1 | reads 100 | | 100 |
| 2 | | reads 100 | 100 |
| 3 | writes 99 | | 100, not committed yet |
| 4 | | wants to write 99, waits for order 1 | 100 |
| 5 | commits | | 99 |
| 6 | | writes 99, commits | 99 |

Two pieces are sold, the stock went down by one. The update of order 1 is lost. With 10 connections, up to 10 orders at a time read the same number, so the stock goes down much more slowly than the pieces are sold.

## The solution

```ts
const products = await manager.find(Product, {
  where: { id: In(productIds) },
  order: { id: 'ASC' },
  lock: { mode: 'pessimistic_write' }, // SELECT ... FOR UPDATE
});
```

**Why it works under Read Committed.** Order 2 now waits already at the read, in step 2. When order 1 commits, PostgreSQL gives order 2 the new version of the row, with 99, not the one from before the wait. The check and the write use a number that nobody else can change until `COMMIT`. If the stock has run out, the order gets an honest 409.

**Why in id order.** An order with products A and B and an order with B and A would each lock one row and wait for the other. PostgreSQL would abort one of them, and the buyer would get a 500. When everybody locks the lower id first, the second order simply waits.

**The write** is one `UPDATE` with `stock = p.stock - r.quantity` for all products. The rows are already locked, so an absolute number would also be correct here. The relative form stays correct even if somebody removes the lock, and then the constraint `CHECK (stock >= 0)` stops the sale of missing pieces, although with a 500.

The patch also adds a test with parallel purchases of two products.

**The price.** Orders for one product go one by one, and each holds the row until its `COMMIT`. Keep this transaction short.

## When to choose another variant

All of these passed the check:

- **Conditional `UPDATE ... SET stock = stock - n WHERE id = ... AND stock >= n`**, product by product in id order, in one transaction. If a statement changes no row, roll everything back. PostgreSQL checks the condition again on the new version of the row after the wait, so no separate lock is needed. Choose it when the rule fits into `WHERE`.
- **Optimistic locking**, by a `version` column or by comparing the stock, with retries. Choose it when conflicts are rare. For a sale of one product it is a poor choice: our orders needed up to 35 retries.
- **`REPEATABLE READ` or `SERIALIZABLE`** with a retry of the whole transaction on 40001. Choose `SERIALIZABLE` when the rule depends on many rows and there is no single row to lock.

These looked like solutions but failed the check:

- a mutex in Node: every copy of the API has its own;
- one lock per basket, for example an advisory lock on the list of product ids, or a lock on only one product of the order (the lowest id, the highest id or the scarcest one): an order for A and an order for A and B can take different locks and then do not see each other. The lock must cover every product that the order changes;
- `stock = stock - n` without a condition: the constraint stops it, but the buyer gets a 500 instead of a 409;
- a conditional `UPDATE` with `stock > 0` instead of `stock >= n`: correct while everybody buys one piece. With 1 piece left and an order for 2, the condition is true, the constraint stops the sale, and the buyer gets a 500;
- optimistic locking or a stricter isolation level without retries, or with only 3: buyers are turned away while there is stock;
- a conditional `UPDATE` in the order of the request: deadlocks. Answering a deadlock with `OUT_OF_STOCK` does not help: buyers are turned away while there is stock;
- a conditional `UPDATE` without a transaction, in any order of the products: the first one is taken, although the order fails on the second one.

</details>
