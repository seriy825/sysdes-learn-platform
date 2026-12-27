import type { EntityManager } from 'typeorm';

export interface ProductLink {
  id: number;
  name: string;
}

const LIMIT = 4;

/** The products found most often in the same orders, the most frequent first, ties by id. */
export function findBoughtTogether(
  manager: EntityManager,
  productId: number,
): Promise<ProductLink[]> {
  return manager.query<ProductLink[]>(
    `SELECT p.id, p.name
     FROM (
       SELECT other.product_id, count(*) AS orders
       FROM order_items AS own
       JOIN order_items AS other
         ON other.order_id = own.order_id AND other.product_id <> own.product_id
       WHERE own.product_id = $1
       GROUP BY other.product_id
       ORDER BY count(*) DESC, other.product_id
       LIMIT $2
     ) AS top
     JOIN products AS p ON p.id = top.product_id
     ORDER BY top.orders DESC, p.id`,
    [productId, LIMIT],
  );
}
