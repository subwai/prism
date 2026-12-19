import type { GalleryView } from '#data/views/gallery-view';
import { useViewEntries, useViewIndex, useViewState } from '#hooks/use-view';
import type { PhotoEntry } from '@prism/shared';
import { useRef } from 'react';

/** Where the photo a viewer shows is among those it browses, and how to step to another. */
export interface Browsing {
  index: number;
  count: number;
  /**
   * Steps `offset` entries along, round to the start past the end if `wrap`. A viewer that
   * shows a single photo has none.
   */
  step?: (offset: number, wrap?: boolean) => void;
}

/** Browsing `view` from `selected`, choosing entries with `onSelect` as it steps. */
export function useBrowsing(
  view: GalleryView,
  selected: PhotoEntry | null,
  onSelect: (entry: PhotoEntry) => void,
): Browsing {
  const index = useViewIndex(view, selected?.id ?? null);
  const { count } = useViewState(view);
  // The entries either side are read ahead, so stepping to them shows them at once.
  useViewEntries(view, index - 1, index + 2);
  // The steps taken faster than they show, as the arrow keys can in a busy window: every
  // position they went from or to, and where the last one went. While one of those positions
  // is shown, the next step goes on from where the last one went, not from what is on screen.
  // An earlier step can show before a later one, so what is shown may be any of them.
  const steps = useRef<{ passed: Set<number>; to: number } | null>(null);
  return {
    count,
    index,
    step(offset, wrap = false) {
      const last = steps.current;
      const isAhead = last && last.to !== index && last.passed.has(index);
      const chain = isAhead ? last : { passed: new Set([index]), to: index };
      const next = wrap ? (((chain.to + offset) % count) + count) % count : chain.to + offset;
      if (next < 0 || next >= count) {
        return;
      }
      chain.passed.add(next);
      chain.to = next;
      steps.current = chain;
      view
        .entry(next)
        .then((entry) => {
          // Only the latest step selects, should an earlier one's entry take longer to read.
          if (entry && steps.current === chain && chain.to === next) {
            view.rememberIndex(entry.id, next);
            onSelect(entry);
          }
        })
        .catch(() => null);
    },
  };
}
