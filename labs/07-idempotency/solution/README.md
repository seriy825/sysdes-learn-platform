# ⚠️ Spoiler: the solution of lesson 07

Try it yourself first: the lesson README has five hints.

If you have already changed the code or applied your own migrations, run `make start` first: it returns to the start of the lesson with a fresh database and keeps your changes in `git stash`.

```bash
make solution          # applies solution.patch to the lesson code and runs the migration
make check
make solution-revert   # reverts the migration and restores the files
```

<details>
<summary>Explanation</summary>

## The planted problem

The clients send `Idempotency-Key`, and the API ignores it. Every request that reaches `create` becomes an order, so a repeat after a lost answer is a second order.

## The solution

A new table with one row per purchase:

```sql
CREATE TABLE idempotency_keys (
  user_id bigint NOT NULL REFERENCES users (id),
  key text NOT NULL,
  fingerprint text NOT NULL,
  response json,
  created_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (user_id, key)
);
```

`create` does everything in the transaction that already existed:

1. **Claim the key**: `INSERT ... ON CONFLICT DO NOTHING RETURNING key`.
2. If a row was inserted, this is the first request. Check the stock, create the order, save the answer in the row of the key, commit.
3. If no row was inserted, the order already exists. Read the row. If the fingerprint is different, answer 422. Otherwise return the saved answer.

**Parallel repeats.** The primary key is a unique index. When another unfinished transaction has inserted the same key, PostgreSQL makes the second `INSERT` wait until that transaction ends ([Index Uniqueness Checks](https://www.postgresql.org/docs/18/index-unique-checks.html)):

- it committed: the `INSERT` does nothing. The next `SELECT` is a new statement, and at Read Committed every statement sees all that was committed before it started ([Transaction Isolation](https://www.postgresql.org/docs/18/transaction-iso.html)). So it finds the saved answer.
- it rolled back: the key is free, and the waiting request takes it.

**Why the key comes first.** A repeat must not look at the stock: the item was already sold to this customer. The claim also makes parallel repeats wait before they do any work.

**Why one transaction.** The order, the stock and the key are committed together or not at all. We killed one copy of the API in the middle of a purchase. No order was left, and the repeat to the other copy created exactly one. No cleanup code took part in this.

**Fingerprint.** SHA-256 of the products and quantities, after equal products are added up and sorted by id. The same lines in another order are therefore the same content. The price is not part of it, because the client does not send it.

**The saved answer** has the type `json`, not `jsonb`: `json` keeps the text as it was, so a repeat gets the same bytes.

**An empty key or one longer than 255 characters** gets 400. A client with such a bug should learn about it at once. The length counts bytes, so a letter outside of ASCII counts more than once.

**Lifetime.** Every copy of the API deletes keys older than 24 hours, when it starts and then once an hour. Two copies may do it at the same time: a row is deleted only once, and the other copy finds nothing. A repeat that arrives after that is a new purchase, so clients must stop retrying long before.

## Why the half-solutions fail

| Half-solution | What goes wrong |
|---|---|
| SELECT, then INSERT, no unique constraint | parallel requests all find nothing and all create an order |
| a `Map` in memory | the other copy of the API does not know the key, and a restart forgets all of them |
| compare the user and the cart, without a key | a real second purchase of the same thing is lost |
| a key that is unique for all users | the second user gets the answer to the order of the first one |
| the key is committed before the order, in its own transaction | an attempt that breaks midway leaves a key without an order, and all repeats are stuck |
| the same, with a `catch` that deletes the key when the order fails | it helps against errors, but in a killed process no `catch` runs, and the key stays |
| a claimed key that another request may take over after some seconds, without a check at the end | the first attempt was slow, not dead: both finish, and there are two orders |
| a claimed key that can be taken over after some seconds, also when its purchase is finished | a late repeat takes over the key of an existing order and creates a second one |
| the order is saved first, then the key or the answer in a second step | the process dies between the two steps, and the repeat creates a second order. A claim that expires only delays this |
| every answer is saved under the key, also a 500 | one failed statement, for example after a timeout, and all repeats get the old error, although no order exists. Stripe's contract allows this, ours does not |
| the content is not compared | a client that uses a key twice is told that its second order was placed |
| the content is compared when the key is known, but not when a parallel request has just won the key | two different requests at the same moment: the second one waits and then gets 201 with the order of the first one |
| only the products and the total number of items are compared | two quantities are exchanged, and the client gets the old order back |
| only the first line of the order is compared | the client adds a product and gets the old order back |
| the key is looked up or saved after the stock check | a repeat for the last item gets `OUT_OF_STOCK`, although the customer has bought it |

## Other correct variants

- **A key column on `orders`** with `UNIQUE (user_id, key)`, building the answer from the order. There is no second table and nothing to delete. A repeat shows the order as it is now: if it was paid or a product was renamed in between, the body differs from the first answer. The contract allows this. The stock check needs care: a repeat that waited for the product row has to look for the order again.
- **409 instead of waiting**, for example with `pg_try_advisory_xact_lock`. The repeat gets its answer at once and holds no connection, but the client has to try again.
- **Two phases with a lease and a token.** The key is claimed in its own transaction with a random token, and a repeat may take it over after some seconds with a new token. The order and the answer are saved in one transaction, and only if the token is still the same. A slow attempt that lost its key rolls back. This is more code, but no repeat has to wait on a connection. It is the way to go when the work is long.

## The price and the limits

- **A waiting repeat holds a connection from the pool.** The pool of one copy has 10 connections. While 10 requests with one key waited on it, held up by a product row that we locked for 4 seconds, `GET /api/health` on that copy took 2.8 s instead of 3 ms. An order normally takes milliseconds, so this is acceptable here. If the work is long, answer 409 instead.
- **A refused attempt leaves no key.** After `OUT_OF_STOCK` the same key may succeed later, because the refusal is rolled back together with the key. Stripe API v1 decides differently: it saves the result of every request whose execution has begun, also a 500, and returns it to every repeat ([documentation](https://docs.stripe.com/api/idempotent_requests)). That is easier to predict, but the client needs a new key to try again. Our contract allows saving a refusal like `OUT_OF_STOCK`, but not a 500: a repeat after a broken attempt has to create the order.
- **After 24 hours** the same key is a new purchase.
- **Only the database is covered.** A call to a payment provider or an e-mail is not part of the transaction and does not roll back. Such a call needs its own idempotency key.

</details>
