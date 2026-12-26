import type { Metadata } from 'next';
import { OrdersList } from '@/components/orders-list';

export const metadata: Metadata = { title: 'Мои заказы' };

export default function OrdersPage() {
  return (
    <>
      <h1>Мои заказы</h1>
      <OrdersList />
    </>
  );
}
