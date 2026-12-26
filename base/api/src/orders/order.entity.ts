import { Column, Entity, PrimaryGeneratedColumn } from 'typeorm';

export const ORDER_STATUSES = ['new', 'paid', 'shipped', 'delivered', 'cancelled'] as const;
export type OrderStatus = (typeof ORDER_STATUSES)[number];

@Entity('orders')
export class Order {
  @PrimaryGeneratedColumn('identity', { type: 'bigint' })
  id: number;

  @Column('bigint', { name: 'user_id' })
  userId: number;

  @Column('text', { default: 'new' })
  status: OrderStatus;

  @Column('bigint', { name: 'total_cents' })
  totalCents: number;

  @Column('timestamptz', { name: 'created_at', default: () => 'now()' })
  createdAt: Date;
}
