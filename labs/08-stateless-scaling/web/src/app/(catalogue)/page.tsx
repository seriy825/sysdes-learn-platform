import Link from 'next/link';
import { notFound } from 'next/navigation';
import { ProductTile } from '@/components/product-tile';
import { formatMoney } from '@/lib/format';
import { getFromApi } from '@/lib/server-api';
import type { ProductPage } from '@/lib/types';

export default async function CataloguePage({ searchParams }: PageProps<'/'>) {
  const { page = '1' } = await searchParams;
  const result = await getFromApi<ProductPage>(
    `/products?page=${encodeURIComponent(String(page))}`,
  );
  if (!result) notFound();

  if (result.items.length === 0) {
    return (
      <div className="empty">
        <h1>{result.page === 1 ? 'The catalog is empty' : 'No more products here'}</h1>
        {result.page === 1 ? (
          <p>
            Run <code>make seed</code> to fill the database, then reload the page.
          </p>
        ) : (
          <Link className="button" href="/">
            Back to the start
          </Link>
        )}
      </div>
    );
  }

  return (
    <>
      <h1>Catalog</h1>
      <ul className="grid">
        {result.items.map((product) => (
          <li key={product.id}>
            <Link className="card" href={`/products/${product.id}`}>
              <ProductTile id={product.id} name={product.name} />
              <span className="card-name">{product.name}</span>
              <span className="card-price">{formatMoney(product.priceCents)}</span>
            </Link>
          </li>
        ))}
      </ul>
      <nav className="pager" aria-label="Catalog pages">
        {result.page > 1 ? <Link href={`/?page=${result.page - 1}`}>← Previous</Link> : <span />}
        <span>Page {result.page}</span>
        {result.hasNext ? <Link href={`/?page=${result.page + 1}`}>Next →</Link> : <span />}
      </nav>
    </>
  );
}
