export function ProductTile({ id, name }: { id: number; name: string }) {
  return (
    <div className="tile" data-tone={id % 5} aria-hidden="true">
      {name.charAt(0)}
    </div>
  );
}
