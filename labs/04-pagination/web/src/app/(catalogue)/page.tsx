import Link from 'next/link';
import { notFound } from 'next/navigation';
import { ProductTile } from '@/components/product-tile';
import { formatDuration, formatMoney } from '@/lib/format';
import { getTimedFromApi } from '@/lib/server-api';
import type { ProductPage } from '@/lib/types';

export default async function CataloguePage({ searchParams }: PageProps<'/'>) {
  const { page = '1' } = await searchParams;
  const { data: result, elapsed } = await getTimedFromApi<ProductPage>(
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

  const lastPage = Math.ceil(result.total / result.limit);

  return (
    <>
      <h1>Catalog</h1>
      <div className="timing">
        <span>
          API response: <strong>{formatDuration(elapsed)}</strong>
        </span>
        {result.hasNext && <Link href={`/?page=${lastPage}`}>Last page</Link>}
      </div>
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
        <span>
          Page {result.page} of {lastPage}
        </span>
        {result.hasNext ? <Link href={`/?page=${result.page + 1}`}>Next →</Link> : <span />}
      </nav>
    </>
  );
}
