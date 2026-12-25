import { isInsideAny, type TreeRow } from '#components/folder-tree/tree-rows';
import type { Virtualizer } from '@tanstack/react-virtual';
import { type TransitionEvent, useState } from 'react';

// A virtualizer, here TanStack Virtual's, mounts only the rows near the screen, so a long list
// stays light.

/** How a row slides with the rows a folder opens or closes, in pixels. */
export interface Slide {
  /** How far it moves: as far as the rows below its block, so they stay together. */
  shift: number;
  /** Its block's height, which slides out from under the folder's bottom edge, or back. */
  height: number;
  /** How far below the folder's bottom edge it is while its block shows. */
  depth: number;
}

/** A row a closed folder hid, where it was, and how it slides away. */
interface HiddenRow {
  row: TreeRow;
  top: number;
  slide: Slide;
}

/**
 * Maximum folders animated together. Opening more at once (such as Expand All on a large tree)
 * skips motion instead of building a huge Set and sliding thousands of rows.
 */
export const MAX_ANIMATED_FOLDERS = 16;

const EMPTY_SLIDES = new Map<number, Slide>();

/**
 * How each of the `sliding` rows in `[from, to)` moves. A folder's rows follow it, so each run
 * of them slides as one block, clipped at the folder's bottom edge, and the rows below move as
 * far. Blocks further down also move as far as the ones above them.
 *
 * Only rows in the virtualizer's mounted range are scanned, so work stays bounded by the viewport
 * plus overscan even when a tree holds tens of thousands of folders.
 */
export function slidesInRange(
  rows: readonly TreeRow[],
  from: number,
  to: number,
  sliding: (row: TreeRow) => boolean,
  rowHeight: number,
): Map<number, Slide> {
  const result = new Map<number, Slide>();
  const first = Math.max(0, from);
  const last = Math.min(rows.length, to);
  let above = 0;
  let start = -1;
  function endBlock(end: number) {
    const count = end - start;
    for (let index = start; index < end; index += 1) {
      result.set(index, {
        depth: (index - start) * rowHeight,
        height: count * rowHeight,
        shift: (above + count) * rowHeight,
      });
    }
    above += count;
    start = -1;
  }
  for (let index = first; index < last; index += 1) {
    const row = rows[index];
    if (row && sliding(row)) {
      start = start === -1 ? index : start;
    } else if (start !== -1) {
      endBlock(index);
    }
  }
  if (start !== -1) {
    endBlock(last);
  }
  return result;
}

/** Adds `folders` to `opening`, or returns `null` when the batch is too large to animate. */
export function withOpeningFolders(
  opening: ReadonlySet<string>,
  folders: readonly string[],
): Set<string> | null {
  if (folders.length > MAX_ANIMATED_FOLDERS) {
    return null;
  }
  const next = new Set(opening);
  for (const folder of folders) {
    next.add(folder);
    if (next.size > MAX_ANIMATED_FOLDERS) {
      return null;
    }
  }
  return next;
}

/** What opening and closing folders sets moving, until the rows settle. */
interface TreeMotion {
  /** Folders whose children slide out from under them as they appear. */
  opening: Set<string>;
  /** Rows closed folders hid, kept to slide back under them. */
  leaving: Map<string, HiddenRow>;
}

const STILL: TreeMotion = { leaving: new Map(), opening: new Set() };

/** Index range `[from, to)` currently mounted by the virtualizer (viewport plus overscan). */
function visibleRange(virtualizer: Virtualizer<HTMLDivElement, Element>): [number, number] {
  const items = virtualizer.getVirtualItems();
  const [first] = items;
  const last = items.at(-1);
  return first && last ? [first.index, last.index + 1] : [0, 0];
}

/**
 * Opened folders' rows slide out from under them as they appear, and the rows a closed folder
 * hides stay a moment to slide back under it, while the rows below follow. Call `reveal` or
 * `conceal` as folders open or close, with the `rows` from before; `entering` and `leaving`
 * say how rows slide, `stop` skips motion for bulk toggles, and `settle` goes on the rows'
 * container to end the motion.
 */
export function useTreeMotion(
  rows: TreeRow[],
  rowHeight: number,
  virtualizer: Virtualizer<HTMLDivElement, Element>,
) {
  const [motion, setMotion] = useState(STILL);
  /** How the rows of folders opening slide, by index, within the mounted range. */
  const [rangeStart, rangeEnd] = motion.opening.size === 0 ? [0, 0] : visibleRange(virtualizer);
  const entering =
    motion.opening.size === 0
      ? EMPTY_SLIDES
      : slidesInRange(
          rows,
          rangeStart,
          rangeEnd,
          (row) => isInsideAny(row, (id) => motion.opening.has(id)),
          rowHeight,
        );
  function move(update: (previous: TreeMotion) => TreeMotion) {
    if (!matchMedia('(prefers-reduced-motion: reduce)').matches) {
      setMotion(update);
    }
  }
  /** Ends any motion in progress, as before a bulk expand or collapse. */
  function stop() {
    setMotion((previous) => (previous === STILL ? previous : STILL));
  }
  /** Slides out the rows inside `folders`, which are opening, once they appear. */
  function reveal(folders: readonly string[]) {
    if (folders.length === 0) {
      return;
    }
    if (folders.length > MAX_ANIMATED_FOLDERS) {
      stop();
      return;
    }
    move((previous) => {
      const opening = withOpeningFolders(previous.opening, folders);
      return opening ? { ...previous, opening } : STILL;
    });
  }
  /**
   * Slides the rows inside the folders `closing` picks back under them. Only those on screen
   * could be seen leaving, so only they are scanned and kept.
   */
  function conceal(closing: (id: string) => boolean) {
    const items = virtualizer.getVirtualItems();
    const [first] = items;
    const last = items.at(-1);
    if (!first || !last) {
      return;
    }
    const hidden = slidesInRange(
      rows,
      first.index,
      last.index + 1,
      (row) => isInsideAny(row, closing),
      rowHeight,
    );
    const entries = items.flatMap((item) => {
      const row = rows[item.index];
      const slide = hidden.get(item.index);
      return row && slide ? [[row.entry.id, { row, slide, top: item.start }] as const] : [];
    });
    if (entries.length > 0) {
      move((previous) => ({ ...previous, leaving: new Map([...previous.leaving, ...entries]) }));
    }
  }
  // Every row slides for the same time, so the motion is over once none is still sliding.
  function settle(event: TransitionEvent<HTMLElement>) {
    const animations = event.currentTarget.getAnimations({ subtree: true });
    if (!animations.some((animation) => animation instanceof CSSTransition)) {
      setMotion(STILL);
    }
  }
  return {
    conceal,
    entering,
    leaving: [...motion.leaving.values()],
    moving: motion !== STILL,
    reveal,
    settle,
    stop,
  };
}
