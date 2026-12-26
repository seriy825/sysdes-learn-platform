'use client';

export default function ErrorPage({ retry }: { error: unknown; retry: () => void }) {
  return (
    <div className="empty">
      <h1>Не удалось загрузить страницу</h1>
      <p>Сервер не ответил или ответил ошибкой.</p>
      <button className="button" onClick={() => retry()}>
        Попробовать снова
      </button>
    </div>
  );
}
