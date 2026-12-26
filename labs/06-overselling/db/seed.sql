-- The first 20 products of the catalogue go on sale: 100 pieces of each.
UPDATE products SET stock = 100 WHERE id <= 20;
