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
  /**
   * The entry one step before the current one, for -1, or after it, for 1. `undefined` until it has
   * been read, and past either end.
   */
  neighbor?: (offset: -1 | 1) => PhotoEntry | undefined;
}

/**
 * Steps taken faster than they show, as arrow keys can in a busy window: every position they
 * went from or to, and where the last one went.
 */
export interface StepChain {
  /** Positions the chain started from or passed through while waiting to show. */
  passed: Set<number>;
  /** Position the latest step is headed to. */
  to: number;
}

/**
 * Advances `chain` by `offset` from `shownIndex` within `count` entries, wrapping past the ends
 * when `wrap` is true. While `shownIndex` is still an earlier stop in `chain`, the next step
 * continues from `chain.to` rather than from what is on screen.
 */
export function advanceStepChain(
  chain: StepChain | null,
  {
    count,
    offset,
    shownIndex,
    wrap = false,
  }: { count: number; offset: number; shownIndex: number; wrap?: boolean },
): { chain: StepChain; next: number } | null {
  if (count <= 0) {
    return null;
  }
  const isAhead = chain !== null && chain.to !== shownIndex && chain.passed.has(shownIndex);
  const active: StepChain = isAhead ? chain : { passed: new Set([shownIndex]), to: shownIndex };
  const next = wrap ? (((active.to + offset) % count) + count) % count : active.to + offset;
  if (next < 0 || next >= count) {
    return null;
  }
  active.passed.add(next);
  active.to = next;
  return { chain: active, next };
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
  const entryAt = useViewEntries(view, index - 1, index + 2);
  const steps = useRef<StepChain | null>(null);
  return {
    count,
    index,
    neighbor: (offset) => (index === -1 ? undefined : entryAt(index + offset)),
    step(offset, wrap = false) {
      const stepped = advanceStepChain(steps.current, { count, offset, shownIndex: index, wrap });
      if (!stepped) {
        return;
      }
      const { chain, next } = stepped;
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
