import { Body, Controller, Get, Post, Query, UseGuards } from '@nestjs/common';
import { CurrentUser, CurrentUserGuard } from '../users/current-user.js';
import { User } from '../users/user.entity.js';
import { CreateOrderDto } from './create-order.dto.js';
import { ListOrdersQuery } from './list-orders.query.js';
import { OrdersService, type OrderView } from './orders.service.js';

@Controller()
@UseGuards(CurrentUserGuard)
export class OrdersController {
  constructor(private readonly orders: OrdersService) {}

  @Get('users/orders')
  async latest(
    @CurrentUser() user: User,
    @Query() { limit, status }: ListOrdersQuery,
  ): Promise<{ items: OrderView[] }> {
    return { items: await this.orders.latest({ userId: user.id, limit, status }) };
  }

  @Post('orders')
  create(@CurrentUser() user: User, @Body() body: CreateOrderDto): Promise<OrderView> {
    return this.orders.create(user.id, body.items);
  }
}
