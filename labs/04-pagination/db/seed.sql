-- Runs in the transaction of the base seed. Adds products up to 500,000. They arrive in supplier
-- imports: all products of one import share its created_at, with microseconds, as now() gives it.
-- The imports get their ids in an order that has nothing to do with their time.
\set total_products 500000

INSERT INTO products (id, name, description, price_cents, stock, created_at)
SELECT n,
       (ARRAY['North', 'Orion', 'Forest', 'Wave', 'Graphite', 'Amber', 'Comet', 'Mist', 'Spark', 'Polar'])[1 + floor(pg_temp.rnd(n, 61) * 10)::integer]
         || ' ' ||
       (ARRAY['Mug', 'Backpack', 'Lamp', 'Notebook', 'Headphones', 'Blanket', 'Thermos', 'Keyboard', 'T-shirt', 'Umbrella'])[1 + floor(pg_temp.rnd(n, 60) * 10)::integer]
         || ' #' || n,
       'Demo catalog product. SKU ' || lpad(n::text, 6, '0') || '.',
       pg_temp.price(n),
       100 + floor(pg_temp.rnd(n, 62) * 900)::integer,
       timestamptz '2022-12-01 00:00:00+00' + pg_temp.rnd(import, 80) * interval '1460 days'
FROM (
  SELECT import, size, :products + sum(size) OVER (ORDER BY import) AS last_id
  FROM (
    -- From 10 to 3,009 products, small imports are more frequent.
    SELECT import, 10 + floor(pg_temp.rnd(import, 81) * pg_temp.rnd(import, 82) * 3000)::integer AS size
    FROM generate_series(1, 2000) AS import
  ) AS sized
) AS imports
CROSS JOIN LATERAL generate_series(last_id - size + 1, least(last_id, :total_products)) AS n;

SELECT setval(pg_get_serial_sequence('products', 'id'), max(id)) FROM products \g /dev/null
