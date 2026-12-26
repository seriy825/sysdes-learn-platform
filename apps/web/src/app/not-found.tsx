import Link from 'next/link';

export default function NotFound() {
  return (
    <div className="empty">
      <h1>Ничего не нашлось</h1>
      <p>Такой страницы или товара нет.</p>
      <Link className="button" href="/">
        Перейти в каталог
      </Link>
    </div>
  );
}
