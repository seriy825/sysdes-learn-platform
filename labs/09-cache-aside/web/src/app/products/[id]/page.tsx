import type { Metadata } from 'next';
import Link from 'next/link';
import { notFound } from 'next/navigation';
import { cache } from 'react';
import { BuyForm } from '@/components/buy-form';
import { ProductTile } from '@/components/product-tile';
import { formatMoney } from '@/lib/format';
import { getFromApi } from '@/lib/server-api';
import type { ProductDetails } from '@/lib/types';

const getProduct = cache((id: string) =>
  getFromApi<ProductDetails>(`/products/${encodeURIComponent(id)}`),
);

export async function generateMetadata({ params }: PageProps<'/products/[id]'>): Promise<Metadata> {
  const product = await getProduct((await params).id);
  return { title: product?.name ?? 'Product not found' };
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
        <p className="muted">In stock: {product.stock}</p>
        <BuyForm key={product.id} productId={product.id} stock={product.stock} />
        {product.boughtTogether.length > 0 && (
          <section className="bought-together">
            <h2>Bought together</h2>
            <ul>
              {product.boughtTogether.map(({ id, name }) => (
                <li key={id}>
                  <Link href={`/products/${id}`}>{name}</Link>
                </li>
              ))}
            </ul>
          </section>
        )}
      </div>
    </article>
  );
}
