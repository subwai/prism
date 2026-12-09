import type { ReactNode } from 'react';

/**
 * A label over the foot of a photo or video, on a scrim so it reads over any picture, such as
 * a card's name beside an icon for what kind of entry it is. A long label is cut short at the
 * picture's edge. Its parent must be positioned and clip its corners.
 *
 * The scrim shows only while its parent shows an image, and fades in with it. Over a tile still
 * waiting for its picture, the label reads fine on its own, and the dark band only looked dirty.
 */
export function MediaCaption({ icon, children }: { icon: ReactNode; children?: ReactNode }) {
  return (
    <>
      <span className="to-scrim ease-swift pointer-events-none absolute inset-0 bg-linear-to-b from-transparent from-55% opacity-0 transition-opacity duration-180 [:has(img:not([hidden]))>&]:opacity-100" />
      <span className="text-on-media text-shadow-overlay icon-xs absolute right-1.75 bottom-1.75 left-1.75 z-1 flex items-center gap-1.25 text-xs">
        {icon}
        {children && <span className="truncate">{children}</span>}
      </span>
    </>
  );
}
