import {
  type ListVirtualizer,
  offsetToShow,
  type ScrollAlign,
  scrollOf,
  scrollScroller,
  wheelDistance,
} from '#components/capped-scroll/capped-scroll';
import { observeElementOffset, useVirtualizer } from '@tanstack/react-virtual';
import { useCallback, useLayoutEffect, useReducer, useRef } from 'react';

// A virtualizer, here TanStack Virtual's, mounts only the rows near the screen, so a long list
// stays light. Its offsets here are always into the whole list; the scroller is capped short of
// a long one (see `cappedScroll`).

/** What `useVirtualizer` takes, less how it scrolls, which this hook decides. */
type CappedVirtualizerOptions = Omit<
  Parameters<typeof useVirtualizer<HTMLElement, Element>>[0],
  'observeElementOffset' | 'scrollToFn'
>;

/** How long a smooth scroll takes: brisker than Chromium's own smooth scrolling. */
const SMOOTH_SCROLL_MS = 250;

/** Eases a scroll out, quick at first and slowing as it lands. */
function easeOut(progress: number) {
  return 1 - (1 - progress) ** 3;
}

/**
 * TanStack Virtual's virtualizer for a list that may be longer than Chromium lets an element
 * get, in a scroller capped short of it (see `cappedScroll`). The virtualizer keeps to offsets
 * into the whole list, which this maps to and from the scroller's.
 *
 * The virtualizer's own `scrollToIndex` and `scrollBy` stop at the scroller's end, short of
 * what is past it, and a pixel of a capped scroller is many of the list's, which loses small
 * moves. So this scrolls the list itself, by its own pixels, and gives the ways to:
 *
 * - `wheel`, a ref for the scroller, which scrolls a list over the cap as far as a wheel or
 *   trackpad turns, as the browser scrolls a list that fits;
 * - `scrollBy`, for keys that scroll, which does the same;
 * - `scrollToIndex`, which brings an item into view, at once or smoothly, and `scrollingTo`,
 *   the item a smooth scroll heads for;
 * - `measure`, which lays the items out again at a new size and keeps the list in place;
 * - `shift`, how far a capped scroller is short of the whole list where it is scrolled to, to
 *   take off each item's place as it is drawn.
 */
export function useCappedVirtualizer(options: CappedVirtualizerOptions) {
  const horizontal = options.horizontal ?? false;
  // Where the list was last scrolled to here, in the whole list and in the scroller. The
  // scroller keeps whole pixels, each several of a list over the cap, so while it stays on the
  // pixel it was scrolled to, the list stays exactly where it was put, and is drawn against
  // that pixel.
  const written = useRef<{ full: number; shown: number } | null>(null);
  // Tells the virtualizer where the list is, in the whole list.
  const reportOffset = useRef<((offset: number, isScrolling: boolean) => void) | null>(null);
  // Draws the list again where it was scrolled to.
  const [, redraw] = useReducer((draws: number) => draws + 1, 0);
  const smoothScroll = useRef(0);
  // The item a smooth scroll under way heads for.
  const scrollingTo = useRef<number | null>(null);

  /** Where the list is in the whole list, with the scroller at `shown`. */
  const fullOffset = useCallback((instance: ListVirtualizer, shown: number) => {
    const scroll = scrollOf(instance);
    const last = written.current;
    const kept = last && scroll.size < instance.getTotalSize() && last.shown === shown;
    return kept ? last.full : scroll.toFull(shown);
  }, []);

  /**
   * Where the list is now, in the whole list: read from the scroller, as the virtualizer hears
   * of a scroll only at the next frame, and a key pressed before then would scroll from where
   * the list was.
   */
  const offsetNow = useCallback(
    (instance: ListVirtualizer) => {
      const node = instance.scrollElement;
      if (!node) {
        return instance.scrollOffset ?? 0;
      }
      return fullOffset(instance, instance.options.horizontal ? node.scrollLeft : node.scrollTop);
    },
    [fullOffset],
  );

  /** Scrolls the list to `full`, noting where that put the scroller. Returns whether it moved. */
  const moveTo = useCallback((instance: ListVirtualizer, full: number) => {
    const scrolled = scrollScroller(instance, full);
    if (!scrolled) {
      return false;
    }
    written.current = { full, shown: scrolled.after };
    return scrolled.after !== scrolled.before;
  }, []);

  const virtualizer = useVirtualizer({
    ...options,
    observeElementOffset: (instance, onOffset) => {
      // A list over the cap is never said to be scrolling: while it scrolls, the virtualizer
      // takes an offset past the scroller's own end for the scroller bouncing past it, and holds
      // back its corrections for items' sizes until it settles, when they would land twice.
      const report = (offset: number, isScrolling: boolean) => {
        const fits = scrollOf(instance).size === instance.getTotalSize();
        onOffset(offset, isScrolling && fits);
        // The virtualizer draws again only as other items come on screen, but the items of a
        // list over the cap move against the scroller with every offset.
        if (!fits) {
          redraw();
        }
      };
      reportOffset.current = report;
      return observeElementOffset(instance, (offset, isScrolling) =>
        report(fullOffset(instance, offset), isScrolling),
      );
    },
    // The virtualizer scrolls by itself only to keep what is on screen in place as items above
    // it take their measured sizes. Every other scroll goes through this hook.
    scrollToFn: (offset, { adjustments = 0 }, instance) => {
      const full = offset + adjustments;
      // A move too small to change the scroller's pixel fires no scroll event to answer it.
      if (!moveTo(instance, full)) {
        queueMicrotask(() => reportOffset.current?.(full, false));
      }
    },
  });

  /**
   * Stops a smooth scroll under way. While one is, the virtualizer leaves the list where it is
   * as items above take their measured sizes: the scroll heads for its item's place each frame,
   * so correcting for them as well would count each change twice.
   */
  const stopSmoothScroll = useCallback(() => {
    cancelAnimationFrame(smoothScroll.current);
    scrollingTo.current = null;
    virtualizer.shouldAdjustScrollPositionOnItemSizeChange = undefined;
  }, [virtualizer]);

  /** Scrolls to `full` in the whole list, and tells the virtualizer at once. */
  const jumpTo = useCallback(
    (full: number, isScrolling: boolean) => {
      moveTo(virtualizer, full);
      // Passed on at once, since a move too small to change the scroller's pixel scrolls nothing.
      reportOffset.current?.(full, isScrolling);
    },
    [virtualizer, moveTo],
  );

  // A capped scroller holds the list in proportion, so the list would move under it as it
  // grows or shrinks. Kept at the same offset into the whole list instead, as a list that fits
  // is.
  const sized = useRef(0);
  const keepPlace = useCallback(() => {
    const total = virtualizer.getTotalSize();
    if (total !== sized.current && scrollOf(virtualizer).size !== total) {
      moveTo(virtualizer, virtualizer.scrollOffset ?? 0);
      // Drawn again against the scroller's new place, which no scroll event has told of yet.
      redraw();
    }
    sized.current = total;
  }, [virtualizer, moveTo]);
  // After every commit, since the list takes its new size as it renders.
  useLayoutEffect(keepPlace);

  /**
   * Forgets the sizes the items were laid out at, as when the size they are estimated at
   * changes, and keeps the list where it was. Done here at once, rather than at the next
   * commit, so a caller that then scrolls somewhere else has the last word.
   */
  const measure = useCallback(() => {
    virtualizer.measure();
    keepPlace();
  }, [virtualizer, keepPlace]);

  /**
   * Scrolls a list over the cap by `distance` of its own pixels, as the browser scrolls a list
   * that fits, where it would scroll the capped scroller by that many and so the list by many
   * more. A list that fits is left to the browser: returns whether it scrolled.
   */
  const scrollBy = useCallback(
    (distance: number) => {
      const scroll = scrollOf(virtualizer);
      const total = virtualizer.getTotalSize();
      if (scroll.size === total || distance === 0) {
        return false;
      }
      stopSmoothScroll();
      const from = offsetNow(virtualizer);
      jumpTo(Math.min(Math.max(0, from + distance), total - scroll.viewport), true);
      return true;
    },
    [virtualizer, jumpTo, stopSmoothScroll, offsetNow],
  );

  /**
   * The ref for the scroller that scrolls a list over the cap by as many of its own pixels as
   * a wheel or trackpad asks for. Our own, since neither the browser nor TanStack Virtual can
   * scale a wheel.
   */
  const wheel = useCallback(
    (node: HTMLElement) => {
      const handleWheel = (event: WheelEvent) => {
        // Ctrl held is a pinch, not a scroll.
        if (
          !event.ctrlKey &&
          scrollBy(wheelDistance(event, horizontal, scrollOf(virtualizer).viewport))
        ) {
          event.preventDefault();
        }
      };
      node.addEventListener('wheel', handleWheel, { passive: false });
      return () => node.removeEventListener('wheel', handleWheel);
    },
    [virtualizer, horizontal, scrollBy],
  );

  /**
   * Scrolls the item at `index` into view as `align` says, at once or, with `smooth`, on a
   * short ease-out curve. A smooth scroll heads for where the item is each frame, so it lands
   * on it even as items above it take their measured sizes on the way.
   */
  const scrollToIndex = useCallback(
    (index: number, { align, smooth = false }: { align: ScrollAlign; smooth?: boolean }) => {
      stopSmoothScroll();
      const from = offsetNow(virtualizer);
      const target = offsetToShow(virtualizer, { align, index, offset: from });
      if (target === null) {
        return;
      }
      if (!smooth) {
        jumpTo(target, false);
        return;
      }
      virtualizer.shouldAdjustScrollPositionOnItemSizeChange = () => false;
      scrollingTo.current = index;
      const start = performance.now();
      const frame = (now: number) => {
        const progress = Math.min(1, (now - start) / SMOOTH_SCROLL_MS);
        const to = offsetToShow(virtualizer, { align, index, offset: from }) ?? target;
        jumpTo(from + (to - from) * easeOut(progress), true);
        if (progress < 1) {
          smoothScroll.current = requestAnimationFrame(frame);
          return;
        }
        // The last step is reported as a step and then as a stop, so the list is always drawn
        // where it lands. TanStack Virtual draws again only when the items on screen change or
        // scrolling starts or stops, and its own timer says scrolling stopped 150 ms after the
        // last scroll event. On a busy machine a frame can come later than that, and a last
        // step reported only as a stop would then change neither. A turn to the last page,
        // which keeps the same pages on screen, would go on showing the one before.
        reportOffset.current?.(to, false);
        stopSmoothScroll();
      };
      smoothScroll.current = requestAnimationFrame(frame);
    },
    [virtualizer, jumpTo, stopSmoothScroll, offsetNow],
  );

  /** The item a smooth scroll under way heads for, or null if none is. */
  const smoothScrollTarget = useCallback(() => scrollingTo.current, []);

  const offset = virtualizer.scrollOffset ?? 0;
  const last = written.current;
  // Where the scroller is: where the list was last put, while it is still there, or else where
  // the list's offset falls in it, which a scroll event read it from.
  const scrollerAt = last?.full === offset ? last.shown : scrollOf(virtualizer).toShown(offset);
  return {
    measure,
    scrollBy,
    scrollToIndex,
    scrollingTo: smoothScrollTarget,
    // Items sit at their place in the whole list, less how far the scroller is short of it.
    shift: offset - scrollerAt,
    size: scrollOf(virtualizer).size,
    virtualizer,
    wheel,
  };
}
