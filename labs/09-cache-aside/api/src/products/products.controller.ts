import { Body, Controller, Get, NotFoundException, Patch, Query } from '@nestjs/common';
import { IdParam } from '../common/parse-id.js';
import { ChangePriceDto } from './change-price.dto.js';
import { ListProductsQuery } from './list-products.query.js';
import type { Product } from './product.entity.js';
import { type ProductPage, ProductsService } from './products.service.js';

@Controller('products')
export class ProductsController {
  constructor(private readonly products: ProductsService) {}

  @Get()
  async list(@Query() { page, limit }: ListProductsQuery) {
    const { items, hasNext } = await this.products.list(page, limit);
    return { items, page, limit, hasNext };
  }

  @Get(':id')
  async get(@IdParam('id') id: number): Promise<ProductPage> {
    return found(id, await this.products.page(id));
  }

  @Patch(':id')
  async changePrice(
    @IdParam('id') id: number,
    @Body() { priceCents }: ChangePriceDto,
  ): Promise<Product> {
    return found(id, await this.products.changePrice(id, priceCents));
  }
}

function found<T>(id: number, product: T | null): T {
  if (!product) throw new NotFoundException(`Product ${id} not found`);
  return product;
}
