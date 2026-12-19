import type { Virtualizer } from '@tanstack/react-virtual';

// A virtualizer, here TanStack Virtual's, mounts only the rows near the screen, so a long list
// stays light.

/**
 * The longest a list's scroller may get. Chromium stops an element growing at 16,777,216 px,
 * past which the rest of a longer list could not be scrolled to, so this stays clear of it.
 */
export const MAX_SCROLL_SIZE = 15_000_000;

/**
 * How a list `total` pixels long, seen through a `viewport`, scrolls in a scroller no longer
 * than `max`: the `size` of the scroller's content, and how an offset into the scroller maps
 * `toFull`, into the whole list, and back `toShown`. Offsets map in proportion, so both ends
 * meet exactly and dragging the scrollbar reaches every row. A list that fits keeps its
 * offsets as they are.
 *
 * Our own, since TanStack Virtual has no answer for the cap (TanStack/virtual#616). This is
 * the usual one, which react-virtualized takes too; a scrolled pixel moves a list over the cap
 * by more than a pixel, in proportion to how far over it is.
 */
export function cappedScroll(total: number, viewport: number, max = MAX_SCROLL_SIZE) {
  const size = Math.min(total, max);
  const fullEnd = total - viewport;
  const shownEnd = size - viewport;
  return {
    size,
    toFull: (offset: number) => mapOffset(offset, shownEnd, fullEnd),
    toShown: (offset: number) => mapOffset(offset, fullEnd, shownEnd),
  };
}

/** Where `offset`, of a scroller that ends at `from`, falls in one that ends at `to`. */
function mapOffset(offset: number, from: number, to: number) {
  if (from === to) {
    return offset;
  }
  if (offset <= 0) {
    return 0;
  }
  return offset >= from ? to : (offset / from) * to;
}

/** What a wheel event says of how far to scroll, as a `WheelEvent` has it. */
export type Wheel = Pick<WheelEvent, 'deltaMode' | 'deltaX' | 'deltaY'>;

// `WheelEvent.DOM_DELTA_LINE` and `DOM_DELTA_PAGE`, which tests without a browser lack.
const DELTA_LINE = 1;
const DELTA_PAGE = 2;
/** How far a line of a wheel that scrolls in lines goes, as far as Chromium scrolls one. */
const LINE_SIZE = 40;

/**
 * How many pixels `wheel` scrolls a list that runs across, when `horizontal`, or down, through
 * a `viewport` that long. Only the wheel's distance along the list counts, as when the browser
 * scrolls it: a filmstrip moves sideways, not with a wheel turned down.
 */
export function wheelDistance(wheel: Wheel, horizontal: boolean, viewport: number) {
  const delta = horizontal ? wheel.deltaX : wheel.deltaY;
  if (wheel.deltaMode === DELTA_LINE) {
    return delta * LINE_SIZE;
  }
  return wheel.deltaMode === DELTA_PAGE ? delta * viewport : delta;
}

/** How much of the viewport a page key scrolls, as Chromium pages. */
const PAGE_FRACTION = 0.875;

/** What a key press says of how far to scroll, as a `KeyboardEvent` has it. */
export type ScrollKey = Pick<KeyboardEvent, 'key' | 'shiftKey'>;

/**
 * How many pixels `key` scrolls a list down through a `viewport` that tall, as the browser
 * scrolls one: a line for the arrows, most of a screen for Page Up and Down and Space. Null for
 * keys that don't scroll by a distance, which Home and End don't: they go to the ends, which a
 * capped scroller reaches exactly.
 */
export function keyDistance({ key, shiftKey }: ScrollKey, viewport: number): number | null {
  const page = viewport * PAGE_FRACTION;
  switch (key) {
    case 'ArrowDown': {
      return LINE_SIZE;
    }
    case 'ArrowUp': {
      return -LINE_SIZE;
    }
    case 'PageDown': {
      return page;
    }
    case 'PageUp': {
      return -page;
    }
    case ' ': {
      return shiftKey ? -page : page;
    }
    default: {
      return null;
    }
  }
}

// Keep in sync with the filmstrip's px-1.5, which the grid has across, not down.
const STRIP_PADDING = 12;

export type ListVirtualizer = Virtualizer<HTMLElement, Element>;

/**
 * How `virtualizer`'s list scrolls in a scroller no longer than the cap (see `cappedScroll`).
 * It keeps to offsets into the whole list, which these map to and from the scroller's.
 */
export function scrollOf(virtualizer: ListVirtualizer) {
  const { horizontal } = virtualizer.options;
  // The virtualizer's viewport takes in the scroller's padding, which its content does not.
  const viewport =
    (virtualizer.scrollRect?.[horizontal ? 'width' : 'height'] ?? 0) -
    (horizontal ? STRIP_PADDING : 0);
  return { ...cappedScroll(virtualizer.getTotalSize(), viewport), viewport };
}

/**
 * Where an item scrolls to: its start to the top of the list, or, with `auto`, by as little as
 * shows it whole.
 */
export type ScrollAlign = 'start' | 'auto';

/**
 * Scrolls `virtualizer`'s scroller to where `full`, an offset into the whole list, falls in it.
 * Returns where the scroller was and where it is now, across or down as the list runs.
 */
export function scrollScroller(virtualizer: ListVirtualizer, full: number) {
  const node = virtualizer.scrollElement;
  if (!node) {
    return null;
  }
  const { horizontal } = virtualizer.options;
  const offsetOf = () => (horizontal ? node.scrollLeft : node.scrollTop);
  const before = offsetOf();
  node.scrollTo({ [horizontal ? 'left' : 'top']: scrollOf(virtualizer).toShown(full) });
  return { after: offsetOf(), before };
}

/** Where an item is to be scrolled to, and where the list is now, in the whole list. */
interface ItemScroll {
  index: number;
  align: ScrollAlign;
  offset: number;
}

/**
 * The offset into the whole list that shows the item at `index` as `align` says, from where
 * the list is at `offset`, or null if it shows already, or is not laid out.
 */
export function offsetToShow(virtualizer: ListVirtualizer, { index, align, offset }: ItemScroll) {
  // Asking for the total size lays the items out again first, if their sizes changed.
  const last = Math.max(0, virtualizer.getTotalSize() - scrollOf(virtualizer).viewport);
  const item = virtualizer.measurementsCache[index];
  if (!item) {
    return null;
  }
  const { count, paddingEnd, scrollPaddingStart } = virtualizer.options;
  const { viewport } = scrollOf(virtualizer);
  const start = item.start - scrollPaddingStart;
  // The last item shows the padding after it too.
  const end = index === count - 1 ? item.end + paddingEnd : item.end;
  const clamp = (target: number) => Math.min(Math.max(0, target), last);
  if (align === 'start' || start < offset) {
    return clamp(start);
  }
  if (end > offset + viewport) {
    return clamp(end - viewport);
  }
  return null;
}
