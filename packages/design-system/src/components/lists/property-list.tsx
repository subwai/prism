import type { ReactNode } from 'react';

/** Named values, one to a row, such as the fields a photo's file holds. */
export function PropertyList({ children }: { children: ReactNode }) {
  return (
    <dl className="grid grid-cols-[minmax(0,2fr)_minmax(0,3fr)] gap-x-3 gap-y-1">{children}</dl>
  );
}

/** One named value of a `PropertyList`. Long values wrap rather than widen the list. */
export function Property({ name, children }: { name: string; children: ReactNode }) {
  return (
    <>
      <dt className="text-label-secondary text-sm break-words">{name}</dt>
      <dd className="text-label text-sm break-words select-text">{children}</dd>
    </>
  );
}
