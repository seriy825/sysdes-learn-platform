/** The photo, or the first letter of the name when there is none. */
export function Avatar({
  name,
  photo,
  large = false,
}: {
  name: string;
  photo: string | null;
  large?: boolean;
}) {
  return (
    <span className="avatar" data-large={large}>
      {photo ? (
        // next/image has nothing to optimize in a data: address.
        // eslint-disable-next-line @next/next/no-img-element
        <img src={photo} alt={large ? 'Your photo' : ''} />
      ) : (
        <span aria-hidden="true">{name.charAt(0)}</span>
      )}
    </span>
  );
}
