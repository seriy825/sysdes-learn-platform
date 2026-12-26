export default function Loading() {
  return (
    <div className="grid" role="status" aria-label="Загружаем">
      {Array.from({ length: 8 }, (_, index) => (
        <div key={index} className="skeleton skeleton-card" />
      ))}
    </div>
  );
}
