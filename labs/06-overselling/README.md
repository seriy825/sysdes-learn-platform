# 06. Race conditions: overselling stock

This lesson starts from the healthy shop.

## Symptom

A sale: 500 buyers order the same product at the same moment, one piece each. There are 100 pieces in stock. `make load` shows what the shop does:

| | Expected | Measured |
|---|---|---|
| orders accepted (201) | 100 | 500 |
| orders refused (409) | 400 | 0 |
| stock after the sale | 0 | 33-61 |
| pieces sold that the shop never had | 0 | 400 |

Conditions: about 50 runs in several sessions, every one with 500 orders accepted, seed profile `small`, database limited to 2 CPU and 2 GB, one API container with 1 CPU and 10 database connections, a machine with 4 CPU. The remaining stock is random, so yours may also be a little outside the range. All 500 orders took 1.4-2.8 s.

No request failed, and the stock column looks valid: it is not even zero. The table has the constraint `CHECK (stock >= 0)`, and it reported nothing. When the orders come one after another, everything is correct, and `make test` is green.

The simulation: the lesson seed sets the stock of the first 20 products to exactly 100. There are no artificial delays.

## Getting started

```bash
cd labs/06-overselling
make up
make seed      # profile small, a few seconds
make load      # the sale
```

Run all the commands below in this folder. `make load` always sends 500 orders and ignores `VUS` and `DURATION`. Each run takes the first product that still has exactly 100 pieces. When none of the 20 is left, it stops and asks for `make reset`.

## Task

Make the shop sell exactly what it has, however many buyers come at once. The code to change is in `api/src/orders/orders.service.ts`. The API stays the same: 201 for an order, 409 with the code `OUT_OF_STOCK` when there is not enough stock, 404 for an unknown product.

In production the API usually runs in several copies. Your solution has to work with them too.

After a code change, run `make up`, then `make check`.

## Acceptance criteria

`make check` sends half of the orders to the running API and half to a second copy of it, which it starts itself. It judges only the result, not the way you got there:

- 500 parallel orders for 100 pieces: exactly 100 are accepted, 400 are refused with 409 `OUT_OF_STOCK`, the stock is 0;
- as many pieces as the buyers want: nobody is refused;
- mixed orders at the same time: one or two products, listed in either sequence, 1 to 3 pieces of each. When the stock is exactly enough, everyone gets an order. When it is too little, nobody is refused whose order would still fit into the stock that is left at the end. No 5xx, an order is saved in full or not at all, and the stock goes down by exactly the pieces in the orders;
- creating an order still works.

The check creates its own products and buyers and deletes them at the end.

## Where to start

Compare the stock with the orders in `make psql`. The seed created orders 1 to 50000, so everything above came from you:

```sql
SELECT p.id, p.stock, sum(i.quantity) AS ordered
FROM products AS p
JOIN order_items AS i ON i.product_id = p.id
WHERE p.id <= 20 AND i.order_id > 50000
GROUP BY p.id
ORDER BY p.id;
```

Every product started with 100. What should `stock` be, and what is it? The product page shows the same number: http://localhost:3000/products/1.

Then read `create` in `api/src/orders/orders.service.ts`. Write down which SQL statements it sends and in what order.

## Hints

<details>
<summary>Hint 1: where to look</summary>

One order alone is always processed correctly. So do not look for a mistake in a single step. Take two orders and mix their steps: after which step of the first one can the second one start?

</details>

<details>
<summary>Hint 2: see it by hand</summary>

Open two terminals with `make psql` and play two orders for product 20. In both, run:

```sql
BEGIN;
SELECT stock FROM products WHERE id = 20;
```

Now, in each, do what the app does: subtract 1 in your head and write the result with `UPDATE products SET stock = <your number> WHERE id = 20;`. The second `UPDATE` waits. Run `COMMIT` in the first terminal, then in the second. How many pieces were sold, and by how much did the stock go down? `make reset` puts the data back.

</details>

<details>
<summary>Hint 3: what the cause is</summary>

The app reads the stock, decides, and writes a number that it calculated from what it read. Between the read and the write, other orders do the same with the same number. The last write wins, and the others are lost: this is a *lost update*. The transaction does not prevent it, because the default isolation level, Read Committed, lets others change a row that you have only read.

A lock in the memory of Node is not enough: the other copy of the API does not know about it.

</details>

<details>
<summary>Hint 4: three ways out</summary>

- Do not let anyone else touch the row between your read and your write.
- Let the database check and subtract in one statement, and look at how many rows it changed.
- Allow the conflict, but notice it when writing, and start the order again.

Choose one. The PostgreSQL pages in the resources describe the behavior you need for each.

</details>

<details>
<summary>Hint 5: you changed the code, but the check still does not pass</summary>

- **The shop still oversells, but only with mixed orders.** Take an order for A and an order for A and B that arrive together. At which moment does one of them notice the other? Is it early enough, whichever product comes first?
- **5xx.** Look for the error in `docker compose logs api`.
  - `deadlock detected`: one order holds A and waits for B, another holds B and waits for A. What if everybody took them in the same order?
  - `violates check constraint`: the database had to stop a sale that your code allowed. What exactly does your code compare the stock with, and when? Try it with 1 piece left and a buyer who wants 2.
- **Buyers are refused although there is stock.** A conflict with another order is not a shortage, and neither is a deadlock. Try again, and more than a few times: see the measurements below.
- **The stock went down more than the orders contain.** An order took the first product, failed on the second one and did not give the first one back.

</details>

## What to think about next

<details>
<summary>Open when the check has passed: there are answers here</summary>

1. **Why did the constraint not help?** The topic is often shown with a negative stock. Here `CHECK (stock >= 0)` makes that impossible, and the problem becomes harder to notice. A `CHECK` looks only at the new row. Every lost update writes a valid number, so there is nothing to refuse.
2. **The queue at a hot row.** A row lock is held until the end of the transaction. Orders for one product therefore go one by one, and the time each one holds the lock limits the sales per second. What must never happen between taking the lock and `COMMIT`? For example, a call to a payment service.
3. **Coarse locks.** `LOCK TABLE products` or one lock for the whole shop passes the check too. But then a buyer of a mug waits for a buyer of a lamp. The check sells one or a few products at a time and does not see this difference. Would your monitoring?
4. **Reservations.** A buyer needs minutes to pay, and you cannot hold a database lock that long. Shops store a reservation with an expiry time: a short transaction takes the pieces, and they return if the payment does not come. Who returns them, and what if the payment comes a second too late?
5. **The same buyer twice.** Now two different buyers cannot get one piece. But a double click or a retry after a timeout still creates two valid orders. That is a different problem: [idempotency, lesson 07](../../docs/topics.md#07-idempotency).

</details>

## Measurements

<details>
<summary>Open after your own attempt: a comparison of the variants</summary>

`make load`, one API container, the conditions from the first section. For each variant: `make up`, `make reset`, one warm-up run, then five runs. Time is the median, with the range in brackets. All rows come from one session: on another day the start took 1.5-2.2 s on the same kind of machine, so compare the rows with each other, not with your own seconds.

| Variant | Accepted | Oversold | 5xx | Time of 500 orders, s | Retries per run |
|---|---|---|---|---|---|
| start of the lesson | 500 | 400 | 0 | 2.28 (2.19-2.45) | - |
| `SELECT ... FOR UPDATE` | 100 | 0 | 0 | 1.54 (1.44-1.64) | - |
| `UPDATE ... WHERE stock >= n` | 100 | 0 | 0 | 1.33 (1.13-1.46) | - |
| optimistic, compares the stock, with retries | 100 | 0 | 0 | 1.82 (1.64-2.20) | about 630 |
| `SERIALIZABLE` with retries on 40001 | 100 | 0 | 0 | 1.85 (1.71-2.36) | about 780 |

- The start is not slower because of locks: it saves 500 orders, the others only 100.
- `FOR UPDATE` and the conditional `UPDATE` are close to each other. On a hot row, retries are work that is thrown away: 630-780 repeated transactions to sell 100 pieces.
- The number of retries matters. In `make check`, with two copies of the API, one order needed up to 35 retries. With a limit of 3 retries the check failed in 5 runs of 5: buyers got errors although there was enough stock. Our retry variants waited for a short random time before each new attempt.

</details>

## Interview questions

<details>
<summary>1. Ticket sales: how do you avoid selling one seat twice?</summary>

A seat is one row. Take it with one conditional statement: `UPDATE seats SET status = 'held', held_by = $1, held_until = ... WHERE id = $2 AND status = 'free'`. If it changed one row, the seat is yours; if zero, somebody was faster. While the buyer pays, the seat is held by this record with an expiry time, not by an open transaction. The payment then changes `held` to `sold`, again only if the hold is still valid and belongs to this buyer. A unique constraint on the event and the seat in the tickets table is a good second line of defense.

</details>

<details>
<summary>2. Pessimistic or optimistic locking: how do you choose?</summary>

Pessimistic: lock first, then work. Nobody repeats work, but everybody waits. It is good when conflicts are frequent and the transaction is short.

Optimistic: work without a lock, and compare a version when writing. Nobody waits, but the loser starts again. It is good when conflicts are rare, or when a person edits a record for minutes. On a hot row it spends most of its time on retries.

</details>

<details>
<summary>3. Everything is in a transaction. Why is there still a race?</summary>

A transaction guarantees that its changes are saved together or not at all. How much it sees of others depends on the isolation level. Under Read Committed another transaction may change a row right after you read it. `REPEATABLE READ` in PostgreSQL notices this when you write the same row and stops with the error 40001. Then the app must run the whole transaction again, including the reads.

</details>

<details>
<summary>4. Where does a deadlock come from, and how do you avoid it?</summary>

Two transactions lock the same rows in a different order, and each waits for the other. PostgreSQL notices this and aborts one of them. Take locks in one fixed order everywhere, for example by id. Keep transactions short, and be ready to repeat one after the error 40P01.

</details>

<details>
<summary>5. Why not a mutex in the app?</summary>

It works only inside one process. With two copies of the API there are two mutexes, and in our check the shop oversold again. The database is shared by all copies, so the protection belongs there.

</details>

## At work

The same mistake appears wherever the app reads a value, decides and writes it back: stock, balances, seats, coupons with a limited number of uses, counters.

- Look for code that writes an absolute value calculated from an earlier `SELECT`. ORM code like `product.stock -= 1; save(product)` does exactly that.
- Test it with parallel requests. Sequential tests stay green.
- Compare totals regularly: the stock at the start minus the sold pieces must be equal to the stock now. That is how such a mistake is noticed in production.

Start with the simplest tool: a conditional `UPDATE`, or `FOR UPDATE` if the decision needs several rows or logic in the app.

When you do **not** need more than that:

- **A distributed lock** (Redis and others): not needed while all the data is in one database, because one transaction already does the job. It adds a network call and a new question: what if the lock expires while you still work?
- **A queue** in front of the orders: not needed for correctness. It helps when the peak is higher than the database can take, but the buyer then gets the answer later.
- **`SERIALIZABLE` for everything**: useful when a rule covers many rows and there is no single row to lock. For one counter it only adds retries.

When you do not need a lock at all: the value is only shown and a small error is acceptable, for example a view counter, or rows are only added and never changed.

## Resources

- [Transaction Isolation](https://www.postgresql.org/docs/current/transaction-iso.html), PostgreSQL documentation: what Read Committed does with a row that somebody else has changed
- [Explicit Locking](https://www.postgresql.org/docs/current/explicit-locking.html), PostgreSQL documentation: `FOR UPDATE`, how long row locks are held, deadlocks
- [Serialization Failure Handling](https://www.postgresql.org/docs/current/mvcc-serialization-failure-handling.html), PostgreSQL documentation: the errors 40001 and 40P01, and why the whole transaction has to be repeated
- [Check Constraints](https://www.postgresql.org/docs/current/ddl-constraints.html#DDL-CONSTRAINTS-CHECK-CONSTRAINTS), PostgreSQL documentation: what a constraint can see

Ready solution, with spoilers: [solution](solution/README.md).
