# 07. Idempotency

This lesson starts from the healthy shop.

## Symptom

Some customers get two orders for one purchase. Support sees it after network problems: the shop created the order, but the connection broke before the answer arrived. The client could not know what had happened and sent the request again.

`make load` makes 1000 purchases over a network that loses about 10% of the answers. We ran it three times:

| | Run 1 | Run 2 | Run 3 |
|---|---|---|---|
| Purchases | 1000 | 1000 | 1000 |
| Lost answers | 110 | 111 | 104 |
| Orders created | 1110 | 1111 | 1104 |
| **Duplicate orders** | **110** | **111** | **104** |

Conditions: data profile `small`, 5 VUs, database limited to 2 CPU and 2 GB, each copy of the API to 1 CPU, a machine with 4 CPU.

What is simulated: [Toxiproxy](https://github.com/Shopify/toxiproxy) stands between the clients and the API, and for k6 it closes about 10% of the connections after the API has processed the request.

The API runs in two copies, as it would on a real server, so what one copy keeps in its memory the other one does not see.

## Task

Make `POST /api/orders` safe to repeat. The clients (the web app and k6) are ready: they send an `Idempotency-Key` header and repeat a request with the same key while the outcome is unknown. You work only on the server, in `api/`.

The contract of the header:

- `Idempotency-Key` is an opaque string of 1 to 255 characters. The client chooses it, one per purchase. It belongs to one user: the same key of another user is another purchase.
- Repeating a request whose order exists returns 201 and the same order, and changes nothing. The body is the same as in the first answer, as long as nobody changed the order or its products in between. Whether later changes show in it is your choice.
- The same key with different content gets 422, and nothing is created.
- A repeat that arrives while the first request is still being processed may wait and get the answer of the first one. Or it gets 409 with a `code` other than `OUT_OF_STOCK`, and the client tries again.
- There is one order per key, also when the first attempt is slow. A repeat may take over an attempt only if the slow one can then no longer create an order.
- If the first attempt broke midway and created nothing, because the server failed with a 5xx or died, a repeat with the same key creates the order, at the latest 10 seconds later.
- The server remembers a key for at least 24 hours.
- Requests without the header work as before, for old clients. A new key with the same content is a new order: customers do buy the same thing twice.

PostgreSQL is enough. You need no new packages and no Redis.

If you add a table, let it reference `users`. Otherwise `make reset` creates the users again but leaves your old keys behind.

## Acceptance criteria

`make check` sends purchases to both copies of the API and looks at the behavior, not at names. It takes about half a minute:

1. without a key every request is a new order, as before;
2. creating an order works;
3. a repeat after a lost answer returns the first order: 50 purchases, each sent twice, give 50 orders, the same status and body, and the stock is taken once. One of the keys has 255 characters;
4. the same when the repeat reaches the other copy of the API;
5. parallel repeats create one order: 5 keys, each sent 20 times at once. Every answer is the order or 409 "still in progress", and a later repeat returns the order;
6. the same key with other content gets 422 and creates nothing: another product, another quantity in any line, quantities exchanged between two lines, a line added or removed. When two different requests arrive at once, only one of them creates its order. The other one gets 422 or 409 "still in progress", never the order of the first;
7. a key belongs to one user and one purchase: the same key of another user, and a new key with the same content, are new orders;
8. repeats for the last item in stock return the order and never `OUT_OF_STOCK`, one by one and at once;
9. a slow first attempt and its repeats create one order. The check makes the attempt wait 14 seconds, and meanwhile the client repeats against the other copy;
10. a repeat long after the purchase returns the first order. The check repeats a purchase from its beginning, at least 12.5 seconds after the first answer;
11. the database cancels a statement of the first attempt before the order is saved, as after a timeout, and the API lives on: the client may get a 5xx or 409 "still in progress", and a repeat creates the order at the latest 10 seconds later;
12. the API process dies before the order is saved: a repeat to another copy creates the order at the latest 10 seconds later;
13. the API process dies right after the order is saved, before it can do anything else: a repeat to another copy returns that order: the same id, products and quantities.

For the last two the check starts an API process of its own and kills it. The check cannot wait for 24 hours, so it does not test how long you keep the keys.

The check works with its own users and products. At the end, or when you press Ctrl+C, it deletes them together with every row that references them. Rows in your table without a foreign key may stay.

## Where to start

```bash
cd labs/07-idempotency
make up
make seed      # profile small, a few seconds
make load
make check
```

`make load` always makes 1000 purchases, so `DURATION` has no effect here. `VUS` works.

See it in a browser:

1. Open http://localhost:3000 and choose the user "No orders". Remember the number of the newest order in "My orders", if there is one. Then open any product.
2. Break the network of the web app. From now on it loses every answer to a request:
   ```bash
   docker compose exec toxiproxy /toxiproxy-cli toxic add -n lose-answers -t limit_data -a bytes=0 web
   ```
3. Press Buy. The shop says that it does not know whether the order was placed. Do not reload the page.
4. Repair the network:
   ```bash
   docker compose exec toxiproxy /toxiproxy-cli toxic remove -n lose-answers web
   ```
5. Press Buy again, then open "My orders". There are two new orders. After your fix there must be one new order.

Then read `create` in `api/src/orders/orders.service.ts` and ask at every line: what if the connection breaks here? What if a second copy of this request is at the same line?

## Hints

<details>
<summary>Hint 1: where to look</summary>

Buy something in the browser with the developer tools open and look at the headers of `POST /api/orders`. Compare the first request with the second one. What does the server do with this information?

</details>

<details>
<summary>Hint 2: what to remember, and where</summary>

To recognize a repeat, the server must remember the key. To give the same answer, it must remember the answer or be able to build it again. To refuse other content, it must know what the first request asked for. Both copies of the API need all of this.

</details>

<details>
<summary>Hint 3: make load shows 0 duplicates, but parallel repeats fail</summary>

In `make load` a repeat comes after the first request has ended. In real life they can overlap: a double click, two tabs, an impatient proxy. If your code first asks "is the key there?" and then writes it, twenty requests can all get the answer "no" before one of them writes.

Which feature of PostgreSQL lets only one of two simultaneous inserts win?

</details>

<details>
<summary>Hint 4: when to write the key</summary>

Think about the two ways to do it in separate steps. If the order is saved and then the process dies, there is an order without a key. If the key is saved first and then the process dies, there is a key without an order, and every repeat gets stuck. Waiting some seconds and then taking over the key does not tell you whether the first attempt is dead or only slow. How do you make two rows appear together or not at all?

</details>

<details>
<summary>Hint 5: repeats of the last item get OUT_OF_STOCK</summary>

For a repeat, the current stock does not matter: the item was already sold to this customer. Which question must the server ask first, "is there enough stock?" or "have I seen this key?"

</details>

## What to think about next

<details>
<summary>Open when the check has passed: the questions give away parts of the solution</summary>

1. **A refused attempt.** The first request got `OUT_OF_STOCK`, then the stock was filled up, and the client repeats with the same key. Do you run the request again or repeat the refusal? The check accepts both. What would your customer expect, and what would the author of a client library expect?
2. **Work outside of the database.** Now a call to a payment provider becomes a part of the purchase, and the process dies right after that call. The database rolls back everything. What does the repeat do with the payment?
3. **How long to keep keys.** The table grows with every order. What happens to a repeat that arrives after the key was deleted?
4. **What a waiting repeat costs.** If a repeat waits in the database, it holds a connection from the pool. How many impatient clients does it take to stop one copy of the API?
5. **Building the answer again.** If you build the answer from the order instead of saving it, what does a repeat return after the order was paid or the product got another name?

</details>

## Measurements

<details>
<summary>Open after your own attempt: a comparison of the variants</summary>

Duplicates and p95: three runs of `make load` each, conditions as in the symptom. Parallel repeats: one run of `make check`, 5 keys sent 20 times at once and then once more.

| Variant | Duplicates in `make load` | Orders for 5 keys in the parallel check | p95 of POST, ms |
|---|---|---|---|
| start | 110, 111, 104 | 105 | 16.1, 11.0, 12.5 |
| keys in the memory of the process | 46, 55, 53 | 10 | 15.9, 15.6, 10.5 |
| SELECT, then INSERT, no unique constraint | 0, 0, 0 | 23 | 17.1, 12.7, 15.2 |
| ready solution | 0, 0, 0 | 5 | 18.4, 13.6, 14.1 |

- Keys in memory help only when the repeat reaches the same copy. With two copies about half of the duplicates stay.
- SELECT, then INSERT looks perfect in `make load`, where repeats come one after another. Only parallel repeats show the bug.
- The runs of one variant differ more from each other than the variants do. We did not measure a clear price of the protection in p95.

</details>

## Interview questions

<details>
<summary>1. How do you make a payment API safe to retry?</summary>

The client creates a key for every payment and sends it again with every retry. The server claims the key with a unique constraint before it does the work. The key, the result and the answer are saved in one transaction. A repeat gets the saved answer, the same key with other parameters gets an error, and a parallel repeat waits or gets 409. Keys live longer than the clients keep retrying. The call to the bank is outside of your transaction, so it needs its own idempotency key.

</details>

<details>
<summary>2. Is exactly-once delivery possible?</summary>

Not over a network that can lose messages: when the answer does not come, the sender cannot tell a lost request from a lost answer. It can send once and risk a loss (at most once), or repeat and risk a duplicate (at least once). In practice you choose at least once and remove the duplicates on the receiving side. The message may arrive several times, but its effect happens once.

</details>

<details>
<summary>3. Why is "check whether the key exists, then insert it" not enough?</summary>

Between the two steps another request can do the same check and also find nothing. Two copies of the API do not share a lock in memory. The decision must be made in one place and in one step, for example by a unique index in the database.

</details>

<details>
<summary>4. Why not recognize duplicates by the user and the content of the cart?</summary>

Customers do buy the same thing twice. The server cannot tell a repeat from a second purchase, only the client knows this. The key is how the client says it.

</details>

<details>
<summary>5. What do you do when the same key arrives with different content?</summary>

Refuse it, for example with 422. Most likely it is a bug in the client that uses one key for two operations. If you return the old answer, the client believes that the second order was placed. To notice it, save a fingerprint of the content with the key.

</details>

## At work

Where you need it:

- payments, orders and other operations that must not happen twice;
- webhooks: the sender repeats them until you answer, so save the id of the event;
- queue consumers: with at-least-once delivery the same message can come again.

When it is **not** needed:

- `GET`: it changes nothing;
- operations that are idempotent by nature: `PUT` with the full new state, `DELETE` by id. Repeating them leads to the same state;
- when a rare duplicate does no harm and is cheaper than storing the keys.

Disabling the button after a click is good UI, but no protection: it does not help with a lost answer, a second tab or a proxy that repeats the request.

## Resources

- [Idempotent requests](https://docs.stripe.com/api/idempotent_requests), Stripe documentation: a contract used in production. API v1 allows keys of up to 255 characters, removes them after at least 24 hours and compares the parameters. One difference to our contract: it also saves errors, even a 500, and returns them to every repeat. With us a broken attempt can be repeated with the same key
- [The Idempotency-Key HTTP Header Field](https://datatracker.ietf.org/doc/draft-ietf-httpapi-idempotency-key-header-09), IETF draft, version 09, not an RFC: 400 for a missing key, 422 for another payload, 409 while the first request is in progress. It defines the value as a quoted string, while Stripe sends it without quotes. Our API takes the value as it is
- [Index Uniqueness Checks](https://www.postgresql.org/docs/18/index-unique-checks.html), PostgreSQL documentation: what happens when two transactions insert the same key
- [Transaction Isolation](https://www.postgresql.org/docs/18/transaction-iso.html), PostgreSQL documentation: what a statement sees at Read Committed
- [Idempotent](https://developer.mozilla.org/en-US/docs/Glossary/Idempotent), MDN: which HTTP methods are idempotent by definition
- [Toxiproxy](https://github.com/Shopify/toxiproxy#toxics): the kinds of network problems it can simulate, here `limit_data`

Ready solution, with spoilers: [solution](solution/README.md).
