import { Injectable } from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { Repository } from 'typeorm';
import { findBoughtTogether, type ProductLink } from './bought-together.js';
import { Product } from './product.entity.js';

export type ProductPage = Product & { boughtTogether: ProductLink[] };

@Injectable()
export class ProductsService {
  constructor(@InjectRepository(Product) private readonly products: Repository<Product>) {}

  /** Reads one row more than the limit, which tells whether there is a next page. */
  async list(page: number, limit: number): Promise<{ items: Product[]; hasNext: boolean }> {
    const rows = await this.products.find({
      order: { id: 'ASC' },
      skip: (page - 1) * limit,
      take: limit + 1,
    });
    return { items: rows.slice(0, limit), hasNext: rows.length > limit };
  }

  async page(id: number): Promise<ProductPage | null> {
    const product = await this.products.findOneBy({ id });
    if (!product) return null;
    return { ...product, boughtTogether: await findBoughtTogether(this.products.manager, id) };
  }

  async changePrice(id: number, priceCents: number): Promise<Product | null> {
    const [rows] = await this.products.query<[Product[], number]>(
      `UPDATE products SET price_cents = $2 WHERE id = $1
       RETURNING id, name, description, price_cents AS "priceCents", stock, created_at AS "createdAt"`,
      [id, priceCents],
    );
    return rows[0] ?? null;
  }
}
