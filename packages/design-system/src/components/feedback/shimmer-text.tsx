import type { ReactNode } from 'react';

/**
 * A widely tracked, uppercase label with a tw-shimmer highlight sweeping across it.
 *
 * Clipped to its own box. The highlight is a band that slides from one side of the label to
 * well past the other. The label's letters hide it outside them, but it still counts towards
 * how wide the page is, so a long label flashed scrollbars on the window on every sweep.
 */
export function ShimmerText({ children }: { children: ReactNode }) {
  return (
    // Negative right margin cancels the tracking after the last letter so it centers optically.
    <span className="shimmer text-label-tertiary tracking-loading -mr-(--tracking-loading) inline-block overflow-clip text-2xl font-extralight uppercase select-none">
      {children}
    </span>
  );
}
