import { tv } from '#cn';
import type { ReactNode } from 'react';

// The toolbar fades, not this wrapper. A toolbar's blur only sees what is behind it while none
// of its ancestors is see-through, so fading the wrapper left the toolbar unblurred until the
// fade ended, and the blur then snapped on.
const floatingControls = tv({
  base: 'pointer-events-none absolute inset-x-0 flex justify-center *:pointer-events-auto *:opacity-0 *:transition-opacity group-focus-within:*:opacity-100 group-hover:*:opacity-100 group-data-idle:*:opacity-0!',
  variants: {
    position: { bottom: 'bottom-4', top: 'top-4' },
  },
});

/**
 * Centres a `FloatingToolbar` along the top or bottom of the media it floats over, kept out of
 * the way until the pointer or focus is inside the nearest `group`, such as the viewer. While
 * that group is marked `data-idle`, it stays hidden even then.
 */
export function FloatingControls({
  position,
  children,
}: {
  position: 'top' | 'bottom';
  children: ReactNode;
}) {
  return <div className={floatingControls({ position })}>{children}</div>;
}
