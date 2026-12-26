# ⚠️ Spoiler: the solution of lesson 04

Try it yourself first: the lesson README has five hints.

`make solution` needs unchanged files. If you have already edited the code, run `make start` first: it moves your changes to `git stash` and creates the database again.

```bash
make solution          # applies solution.patch to the lesson code and rebuilds the app
make check
make solution-revert   # restores the files
```

There is no migration: the index that the solution needs exists from the start.

<details>
<summary>Explanation</summary>

## The planted problem

The catalog is paged by number. This one decision has three effects:

- `OFFSET` makes the database walk through all the skipped rows. At the end of the feed it reads 10,918 pages of 8 KB to return 24 products, although the index is used.
- `total` needs a `COUNT(*)` over the whole table, 6,868 pages more on every request, page 1 included.
- A page is "rows number 25 to 48 from the top". When five products appear at the top, five products of page 1 move to page 2. When products disappear, others are skipped.

## The solution

The cursor holds the place of the last product: its `created_at` and `id`. The next page is what comes after this place:

```sql
SELECT ... FROM products
WHERE (created_at, id) < ($1::timestamptz, $2)
ORDER BY created_at DESC, id DESC
LIMIT 25;
```

**The row comparison.** `(created_at, id) < (x, y)` compares from left to right: first the time, and only if it is equal the `id`. This is exactly "after x, y" in a feed that is sorted by both columns in descending order.

**Why the index fits.** The index `(created_at DESC, id DESC)` is ordered in the same way. PostgreSQL uses the whole comparison as `Index Cond`, goes straight to the place and reads 25 entries in a row. We measured 4 to 5 pages of 8 KB at any depth.

**Trap 1: ties.** A supplier import gives hundreds of products one `created_at`. A cursor with the time alone skips the rest of the import. In our walk by 100 it lost 441,200 of 500,000 products.

**Trap 2: microseconds.** `timestamptz` holds microseconds, a JavaScript `Date` milliseconds. TypeORM returns a `Date`, so `.123456` turns into `.123`. Then the products of the same import count as newer than the cursor and are skipped: 441,200 were lost again, although the cursor holds both columns. This is why the query returns the time a second time as text, made with `to_char`.

**No count.** The query asks for `limit + 1` rows. If the extra one comes, there is a next page. It is not shown.

**Validation.** `decodeCursor` accepts only what `encodeCursor` could have made: the exact format, a date that exists, a positive `id` in the safe range. Everything else gives 400 before it gets to SQL.

**Web.** "Next" and "Back to the start" replace the page numbers. The cursor is in the address, so Back and a saved link work.

p95 with 5 parallel requests at pages 1, 5000 and 20834: 104, 159 and 287 ms before, 7, 6 and 5 ms after. The conditions and all variants are in the "Measurements" of the lesson.

## Other correct variants

- `created_at <= x AND (created_at < x OR id < y)`. Only the first part is an `Index Cond`: the database starts at the beginning of the import and filters out the part that was already shown. It read up to 42 pages in the check, and it gets worse with larger imports. Useful for a database without row comparison, or when the columns are sorted in different directions.
- A cursor in another format, for example JSON with the time as a number of microseconds. The client does not look into it, so any format will do that keeps the precision. It passes the check.

## What does not work

| Variant | What happens |
|---|---|
| no count or a cached one, `OFFSET` stays | page 1 is fast, deep pages are slow, repeats and gaps stay |
| deferred join: `OFFSET` over ids only | reads 4,222 pages instead of 10,918 at the end of the feed, but not faster here; repeats and gaps stay |
| the number of skipped rows inside a cursor | the same `OFFSET` in another wrapping |
| a cursor with `id` only, the feed sorted by time | `id` does not follow the time: 493,120 products were lost |
| the feed sorted by `id` | fast and stable, but it is not "newest first" any more |
| `created_at < x OR (created_at = x AND id < y)` | the right products, but not an `Index Cond` in one index scan. In the middle of the feed PostgreSQL walked the index from the top and filtered: 5,170 pages at page 10000, as many as with `OFFSET`. Our check read only about half of the feed in 60 s. Near the end the planner chose a bitmap scan, and it was fast |
| a cursor with the `id` of the last product, its position looked up in the table | passes everything until that product is deleted: then the comparison is with `NULL`, and the feed ends |
| `nextCursor` whenever the page is full | the feed ends with an empty page if the number of products is divisible by `limit` |

</details>
