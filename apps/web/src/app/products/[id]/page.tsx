import type { Metadata } from 'next';
import { notFound } from 'next/navigation';
import { cache } from 'react';
import { BuyForm } from '@/components/buy-form';
import { ProductTile } from '@/components/product-tile';
import { formatMoney } from '@/lib/format';
import { getFromApi } from '@/lib/server-api';
import type { Product } from '@/lib/types';

const getProduct = cache((id: string) =>
  getFromApi<Product>(`/products/${encodeURIComponent(id)}`),
);

export async function generateMetadata({ params }: PageProps<'/products/[id]'>): Promise<Metadata> {
  const product = await getProduct((await params).id);
  return { title: product?.name ?? 'Товар не найден' };
}

export default async function ProductDetailsPage({ params }: PageProps<'/products/[id]'>) {
  const product = await getProduct((await params).id);
  if (!product) notFound();

  return (
    <article className="product">
      <ProductTile id={product.id} name={product.name} />
      <div>
        <h1>{product.name}</h1>
        <p className="product-price">{formatMoney(product.priceCents)}</p>
        <p>{product.description}</p>
        <p className="muted">На складе: {product.stock} шт.</p>
        <BuyForm key={product.id} productId={product.id} stock={product.stock} />
      </div>
    </article>
  );
}
