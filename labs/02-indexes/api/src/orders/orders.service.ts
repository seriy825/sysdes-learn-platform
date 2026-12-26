import {
  BadRequestException,
  ConflictException,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import { InjectDataSource } from '@nestjs/typeorm';
import { DataSource, In } from 'typeorm';
import { Product } from '../products/product.entity.js';
import { type CreateOrderItemDto, MAX_QUANTITY } from './create-order.dto.js';
import { OrderItem } from './order-item.entity.js';
import {
  type LatestOrdersFilter,
  latestOrdersQuery,
  type OrderItemRow,
  orderItemsQuery,
} from './order-queries.js';
import { Order } from './order.entity.js';

type OrderItemView = Omit<OrderItemRow, 'orderId'>;
export type OrderView = Omit<Order, 'userId'> & { items: OrderItemView[] };

@Injectable()
export class OrdersService {
  constructor(@InjectDataSource() private readonly dataSource: DataSource) {}

  async latest(filter: LatestOrdersFilter): Promise<OrderView[]> {
    const { manager } = this.dataSource;
    const orders = await latestOrdersQuery(manager, filter).getMany();
    if (orders.length === 0) return [];

    const orderIds = orders.map((order) => order.id);
    const rows = await orderItemsQuery(manager, orderIds).getRawMany<OrderItemRow>();

    const itemsByOrder = new Map<number, OrderItemView[]>(orderIds.map((id) => [id, []]));
    for (const { orderId, ...item } of rows) itemsByOrder.get(orderId)?.push(item);
    return orders.map((order) => toView(order, itemsByOrder.get(order.id) ?? []));
  }

  async create(userId: number, requested: CreateOrderItemDto[]): Promise<OrderView> {
    const quantities = new Map<number, number>();
    for (const { productId, quantity } of requested) {
      quantities.set(productId, (quantities.get(productId) ?? 0) + quantity);
    }
    if ([...quantities.values()].some((quantity) => quantity > MAX_QUANTITY)) {
      throw new BadRequestException(`quantity of one product must not exceed ${MAX_QUANTITY}`);
    }
    const productIds = [...quantities.keys()];

    return this.dataSource.transaction(async (manager) => {
      // Rows are locked in id order, so two overlapping orders cannot deadlock.
      const products = await manager.find(Product, {
        where: { id: In(productIds) },
        order: { id: 'ASC' },
        lock: { mode: 'pessimistic_write' },
      });

      const found = new Set(products.map((product) => product.id));
      const missing = productIds.filter((id) => !found.has(id));
      if (missing.length > 0) {
        throw new NotFoundException({
          statusCode: 404,
          error: 'Not Found',
          code: 'PRODUCT_NOT_FOUND',
          message: `Products not found: ${missing.join(', ')}`,
          productIds: missing,
        });
      }

      const items = products.map((product) => ({
        productId: product.id,
        productName: product.name,
        quantity: quantities.get(product.id) ?? 0,
        unitPriceCents: product.priceCents,
        available: product.stock,
      }));
      const shortages = items.filter((item) => item.quantity > item.available);
      if (shortages.length > 0) {
        throw new ConflictException({
          statusCode: 409,
          error: 'Conflict',
          code: 'OUT_OF_STOCK',
          message: 'Not enough stock',
          items: shortages.map(({ productId, quantity, available }) => ({
            productId,
            requested: quantity,
            available,
          })),
        });
      }

      await manager.query(
        `UPDATE products AS p
         SET stock = p.stock - r.quantity
         FROM unnest($1::bigint[], $2::integer[]) AS r (product_id, quantity)
         WHERE p.id = r.product_id`,
        [items.map((item) => item.productId), items.map((item) => item.quantity)],
      );

      const order = await manager.save(
        manager.create(Order, {
          userId,
          status: 'new',
          totalCents: items.reduce((sum, item) => sum + item.quantity * item.unitPriceCents, 0),
        }),
      );
      await manager.insert(
        OrderItem,
        items.map(({ productId, quantity, unitPriceCents }) => ({
          orderId: order.id,
          productId,
          quantity,
          unitPriceCents,
        })),
      );

      return toView(
        order,
        items.map(({ productId, productName, quantity, unitPriceCents }) => ({
          productId,
          productName,
          quantity,
          unitPriceCents,
        })),
      );
    });
  }
}

function toView(order: Order, items: OrderItemView[]): OrderView {
  const { id, status, totalCents, createdAt } = order;
  return { id, status, totalCents, createdAt, items };
}
