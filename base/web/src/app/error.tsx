'use client';

export default function ErrorPage({ retry }: { error: unknown; retry: () => void }) {
  return (
    <div className="empty">
      <h1>The page could not be loaded</h1>
      <p>The server did not respond or returned an error.</p>
      <button className="button" onClick={() => retry()}>
        Try again
      </button>
    </div>
  );
}
