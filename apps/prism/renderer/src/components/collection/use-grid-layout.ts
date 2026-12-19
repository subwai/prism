import { useCappedVirtualizer } from '#components/capped-scroll/use-capped-virtualizer';
import { useKeepInView } from '#components/collection/use-keep-in-view';
import { type RefObject, useCallback, useLayoutEffect, useState } from 'react';

// A virtualizer, here TanStack Virtual's, mounts only the rows near the screen, so a long list
// stays light.
// Overscan is the rows past the edges of the screen that stay mounted, so a scroll finds them
// ready.

// Keep in sync with the collection's row gap-3 and px-2.
export const GAP = 12;
const ROW_PADDING = 16;

interface GridLayoutOptions {
  /** How many entries the list holds. */
  count: number;
  /** How wide a card is, in pixels; in the grid, cards stretch to fill the row. */
  size: number;
  /** One row of cards that scrolls sideways, as the filmstrip has, rather than a grid. */
  horizontal: boolean;
  /** The element that scrolls. */
  scroller: RefObject<HTMLElement | null>;
  /**
   * Called with the entries on screen, from `start` up to `end`, each time they change. It
   * leaves out the rows rendered past either edge.
   */
  onRowsOnScreen: (start: number, end: number) => void;
}

/**
 * Lays entries out in rows of as many cards as fit the width, or in one row that scrolls
 * sideways, rendering only the rows on screen. `measure` goes on the sizer inside the
 * scroller, and `anchor` and `wheel` on the scroller itself.
 */
export function useGridLayout({
  count,
  size,
  horizontal,
  scroller,
  onRowsOnScreen,
}: GridLayoutOptions) {
  const [width, setWidth] = useState(0);
  const columns = horizontal
    ? 1
    : Math.max(1, Math.floor((width - ROW_PADDING + GAP) / (size + GAP)));
  // Cards stretch to fill the row, so square thumbnails are as tall as a card is wide.
  const cardWidth = horizontal ? size : (width - ROW_PADDING - GAP * (columns - 1)) / columns;
  const rowSize = Math.max(0, cardWidth) + GAP;
  const {
    virtualizer,
    measure: measureRows,
    scrollToIndex,
    shift,
    size: scrolled,
    wheel,
  } = useCappedVirtualizer({
    count: Math.ceil(count / columns),
    estimateSize: () => rowSize,
    getScrollElement: () => scroller.current,
    horizontal,
    onChange: ({ range }) => {
      if (range) {
        onRowsOnScreen(range.startIndex * columns, Math.min(count, (range.endIndex + 1) * columns));
      }
    },
    overscan: 2,
    // The toolbar already names the folder, so the grid starts just below it.
    paddingEnd: horizontal ? 0 : 16,
    paddingStart: horizontal ? 0 : 16,
    scrollPaddingStart: horizontal ? 0 : 16,
  });
  // Measured while committing, so the first frame (and a crossfade's snapshot of it) already
  // has its columns; waiting for the observer would paint one frame at zero width. The sizer
  // spans the scroller's content box.
  const measure = useCallback((node: HTMLDivElement) => {
    setWidth(node.clientWidth);
    const observer = new ResizeObserver(([entry]) => setWidth(entry?.contentRect.width ?? 0));
    observer.observe(node);
    return () => observer.disconnect();
  }, []);
  // Rows already laid out keep their old size until the virtualizer forgets it. Forgotten
  // before painting, so no frame shows cards of the new size at the old places.
  useLayoutEffect(() => {
    measureRows();
    // oxlint-disable-next-line react/exhaustive-effect-dependencies -- a new size or column count is what makes them stale.
  }, [measureRows, rowSize, columns]);
  const anchor = useKeepInView(horizontal ? virtualizer : null, rowSize);
  /** Scrolls `row` into view, if it is not already. */
  const scrollToRow = useCallback(
    (row: number) => scrollToIndex(row, { align: 'auto' }),
    [scrollToIndex],
  );
  return {
    anchor,
    columns,
    measure,
    rowSize,
    scrollToRow,
    shift,
    size: scrolled,
    virtualizer,
    wheel,
  };
}
