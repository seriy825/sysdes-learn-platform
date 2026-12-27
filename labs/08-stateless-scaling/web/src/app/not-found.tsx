import Link from 'next/link';

export default function NotFound() {
  return (
    <div className="empty">
      <h1>Nothing found</h1>
      <p>There is no such page or product.</p>
      <Link className="button" href="/">
        Go to the catalog
      </Link>
    </div>
  );
}
