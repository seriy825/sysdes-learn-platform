export interface Product {
  id: number;
  name: string;
  description: string;
  priceCents: number;
  stock: number;
}

export interface ProductPage {
  items: Product[];
  page: number;
  limit: number;
  total: number;
  hasNext: boolean;
}

export type OrderStatus = 'new' | 'paid' | 'shipped' | 'delivered' | 'cancelled';

export interface OrderItem {
  productId: number;
  productName: string;
  quantity: number;
  unitPriceCents: number;
}

export interface Order {
  id: number;
  status: OrderStatus;
  totalCents: number;
  createdAt: string;
  items: OrderItem[];
}
