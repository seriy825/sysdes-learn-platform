-- Deterministic seed. Optional psql variables: profile (small | medium | full) and reset (0 | 1).
-- The container sets the default profile in SEED_PROFILE. A lesson may point LESSON_SEED to its own
-- SQL file, which then runs in the same transaction after the base rows.
-- Everything runs in one transaction, so an interrupted seed leaves nothing behind.
\set ON_ERROR_STOP on
\set QUIET on
\timing off
SET client_min_messages = warning;

\if :{?profile}
\else
  \getenv profile SEED_PROFILE
\endif
\if :{?reset}
\else
  \set reset 0
\endif

SELECT set_config('seed.profile', :'profile', false) \g /dev/null
DO $$
BEGIN
  IF current_setting('seed.profile') NOT IN ('small', 'medium', 'full') THEN
    RAISE EXCEPTION 'Unknown profile "%". Available: small, medium, full', current_setting('seed.profile');
  END IF;
END $$;

SELECT :'profile' = 'full' AS is_full, :'profile' = 'medium' AS is_medium \gset
\if :is_full
  \set users 1000000
  \set products 100000
  \set orders 5000000
  \set heavy_orders 60000
\elif :is_medium
  \set users 100000
  \set products 20000
  \set orders 500000
  \set heavy_orders 20000
\else
  \set users 10000
  \set products 2000
  \set orders 50000
  \set heavy_orders 5000
\endif

SELECT EXISTS (SELECT 1 FROM users) AND :reset = 0 AS already_seeded \gset
\if :already_seeded
  \echo 'The database is already filled, nothing was changed. To create the data again, run make reset'
  \quit
\endif

SELECT clock_timestamp() AS started_at \gset
\echo Profile :profile

BEGIN;

TRUNCATE order_items, orders, products, users RESTART IDENTITY CASCADE;

-- Rows are generated consistent, so per-row foreign key triggers are skipped for speed.
SET LOCAL session_replication_role = replica;

-- Uniform pseudo-random number in [0, 1) that depends only on its arguments.
CREATE FUNCTION pg_temp.rnd(n bigint, salt bigint) RETURNS float8
  LANGUAGE sql IMMUTABLE PARALLEL SAFE
  RETURN (hashint8extended(n, salt) & 4503599627370495) / 4503599627370496.0::float8;

CREATE FUNCTION pg_temp.price(product_id bigint) RETURNS integer
  LANGUAGE sql IMMUTABLE PARALLEL SAFE
  RETURN 500 + 10 * floor(pg_temp.rnd(product_id, 1) * pg_temp.rnd(product_id, 2) * 5000)::integer;

CREATE FUNCTION pg_temp.item_count(order_id bigint) RETURNS integer
  LANGUAGE sql IMMUTABLE PARALLEL SAFE
  RETURN 1 + floor(pg_temp.rnd(order_id, 3) * 5)::integer;

-- Low numbers are more popular. The modulo keeps products distinct within an order.
CREATE FUNCTION pg_temp.item_product(order_id bigint, line integer, products bigint) RETURNS bigint
  LANGUAGE sql IMMUTABLE PARALLEL SAFE
  RETURN 5 * floor((products / 5) * pg_temp.rnd(order_id, 10 + line) * pg_temp.rnd(order_id, 20 + line))::bigint + line;

CREATE FUNCTION pg_temp.item_quantity(order_id bigint, line integer) RETURNS integer
  LANGUAGE sql IMMUTABLE PARALLEL SAFE
  RETURN 1 + floor(pg_temp.rnd(order_id, 30 + line) * pg_temp.rnd(order_id, 40 + line) * 4)::integer;

\echo '1/5 users'
INSERT INTO users (id, email, name, created_at)
SELECT n,
       'user' || n || '@example.com',
       (ARRAY['Anna', 'Ivan', 'Maria', 'Oleg', 'Elena', 'Pavel', 'Olga', 'Denis', 'Daria', 'Maxim'])[1 + floor(pg_temp.rnd(n, 50) * 10)::integer]
         || ' ' ||
       (ARRAY['Kovalenko', 'Tkach', 'Melnik', 'Bondar', 'Gonchar', 'Kravets', 'Lysenko', 'Shevchuk', 'Moroz', 'Rudenko'])[1 + floor(pg_temp.rnd(n, 51) * 10)::integer],
       timestamptz '2022-12-01 00:00:00+00' + n * (interval '730 days' / :users)
FROM generate_series(1, :users::bigint) AS n;

\echo '2/5 products'
INSERT INTO products (id, name, description, price_cents, stock, created_at)
SELECT n,
       (ARRAY['North', 'Orion', 'Forest', 'Wave', 'Graphite', 'Amber', 'Comet', 'Mist', 'Spark', 'Polar'])[1 + floor(pg_temp.rnd(n, 61) * 10)::integer]
         || ' ' ||
       (ARRAY['Mug', 'Backpack', 'Lamp', 'Notebook', 'Headphones', 'Blanket', 'Thermos', 'Keyboard', 'T-shirt', 'Umbrella'])[1 + floor(pg_temp.rnd(n, 60) * 10)::integer]
         || ' #' || n,
       'Demo catalog product. SKU ' || lpad(n::text, 6, '0') || '.',
       pg_temp.price(n),
       100 + floor(pg_temp.rnd(n, 62) * 900)::integer,
       timestamptz '2023-12-01 00:00:00+00' + n * (interval '365 days' / :products)
FROM generate_series(1, :products::bigint) AS n;

-- Users 1, 2 and 3 are the demo users: heavy, ordinary (12 orders) and without orders.
-- Everyone else gets a skewed share, and a fifth of the users never ordered.
-- Multiplying by a prime scatters both assignments, so neighbouring rows belong to different users.
\echo '3/5 orders'
INSERT INTO orders (id, user_id, status, total_cents, created_at)
SELECT n,
       CASE
         WHEN slot < :heavy_orders THEN 1
         WHEN slot < :heavy_orders + 12 THEN 2
         ELSE 4 + (floor(0.8 * (:users - 3) * pg_temp.rnd(n, 70) * sqrt(pg_temp.rnd(n, 70)))::bigint * 611953) % (:users - 3)
       END,
       CASE
         WHEN age < interval '1 day' THEN 'new'
         WHEN pg_temp.rnd(n, 71) < 0.07 THEN 'cancelled'
         WHEN age < interval '3 days' THEN 'paid'
         WHEN age < interval '12 days' THEN 'shipped'
         ELSE 'delivered'
       END,
       (SELECT sum(pg_temp.item_quantity(n, line) * pg_temp.price(pg_temp.item_product(n, line, :products)))
        FROM generate_series(1, pg_temp.item_count(n)) AS line),
       timestamptz '2026-12-01 00:00:00+00' - age
FROM (
  SELECT n,
         (n * 48271) % :orders AS slot,
         (:orders - n + pg_temp.rnd(n, 72)) * (interval '730 days' / :orders) AS age
  FROM generate_series(1, :orders::bigint) AS n
) AS numbered;

\echo '4/5 order_items'
INSERT INTO order_items (order_id, product_id, quantity, unit_price_cents)
SELECT n, product_id, pg_temp.item_quantity(n, line), pg_temp.price(product_id)
FROM generate_series(1, :orders::bigint) AS n
CROSS JOIN LATERAL generate_series(1, pg_temp.item_count(n)) AS line
CROSS JOIN LATERAL (SELECT pg_temp.item_product(n, line, :products) AS product_id) AS product;

SELECT setval(pg_get_serial_sequence('users', 'id'), :users),
       setval(pg_get_serial_sequence('products', 'id'), :products),
       setval(pg_get_serial_sequence('orders', 'id'), :orders) \g /dev/null

SET LOCAL session_replication_role = origin;
\getenv lesson_seed LESSON_SEED
\if :{?lesson_seed}
  \echo 'Lesson data'
  \i :lesson_seed
\endif

COMMIT;

\echo '5/5 VACUUM ANALYZE'
VACUUM (ANALYZE);

\echo
SELECT relname AS "table",
       to_char(n_live_tup, 'FM999G999G999') AS "rows (estimate)",
       pg_size_pretty(pg_total_relation_size(relid)) AS "size with indexes"
FROM pg_stat_user_tables
WHERE relname IN ('users', 'products', 'orders', 'order_items')
ORDER BY pg_total_relation_size(relid);

SELECT 'Done in ' || round(extract(epoch FROM clock_timestamp() - :'started_at'::timestamptz)) || ' s' AS result \gset
\echo :result
