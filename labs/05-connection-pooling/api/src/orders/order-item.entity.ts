import { Column, Entity, PrimaryGeneratedColumn } from 'typeorm';

@Entity('order_items')
export class OrderItem {
  @PrimaryGeneratedColumn('identity', { type: 'bigint' })
  id: number;

  @Column('bigint', { name: 'order_id' })
  orderId: number;

  @Column('bigint', { name: 'product_id' })
  productId: number;

  @Column('integer')
  quantity: number;

  @Column('integer', { name: 'unit_price_cents' })
  unitPriceCents: number;
}
