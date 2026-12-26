import { Controller, Get, NotFoundException, Param, Query } from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { Repository } from 'typeorm';
import { ParseIdPipe } from '../common/parse-id.js';
import { ListProductsQuery } from './list-products.query.js';
import { Product } from './product.entity.js';

@Controller('products')
export class ProductsController {
  constructor(@InjectRepository(Product) private readonly products: Repository<Product>) {}

  @Get()
  async list(@Query() { page, limit }: ListProductsQuery) {
    const rows = await this.products.find({
      order: { id: 'ASC' },
      skip: (page - 1) * limit,
      take: limit + 1,
    });
    return { items: rows.slice(0, limit), page, limit, hasNext: rows.length > limit };
  }

  @Get(':id')
  async get(@Param('id', ParseIdPipe) id: number): Promise<Product> {
    const product = await this.products.findOneBy({ id });
    if (!product) throw new NotFoundException(`Product ${id} not found`);
    return product;
  }
}
