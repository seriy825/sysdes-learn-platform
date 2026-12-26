import { Controller, Get, NotFoundException, Query } from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { Repository } from 'typeorm';
import { IdParam } from '../common/parse-id.js';
import { ListProductsQuery } from './list-products.query.js';
import { Product } from './product.entity.js';

@Controller('products')
export class ProductsController {
  constructor(@InjectRepository(Product) private readonly products: Repository<Product>) {}

  @Get()
  async list(@Query() { page, limit }: ListProductsQuery) {
    const [items, total] = await Promise.all([
      this.products.find({
        order: { createdAt: 'DESC', id: 'DESC' },
        skip: (page - 1) * limit,
        take: limit,
      }),
      this.products.count(),
    ]);
    return { items, page, limit, total, hasNext: page * limit < total };
  }

  @Get(':id')
  async get(@IdParam('id') id: number): Promise<Product> {
    const product = await this.products.findOneBy({ id });
    if (!product) throw new NotFoundException(`Product ${id} not found`);
    return product;
  }
}
