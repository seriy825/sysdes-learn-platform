-- A supplier import arrives: five new products at the top of the catalog.
INSERT INTO products (name, description, price_cents, stock)
SELECT 'New arrival ' || n, 'Demo catalog product. Just arrived.', 1000 * n, 100
FROM generate_series(1, 5) AS n;
