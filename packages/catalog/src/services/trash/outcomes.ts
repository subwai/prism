import { addCounts, addCountsInto, countOf, noCounts } from '#services/trash/counts';
import type { TrashCounts, TrashEntry, TrashMove, TrashRow } from '@prism/shared';

/**
 * A tree of ordered items that prepends and concatenates in O(1) / O(children) without copying
 * descendant arrays at every ancestor depth. Flattened once at the root by `collectList`.
 */
export type OutcomeList<Item> =
  | { kind: 'empty' }
  | { kind: 'one'; item: Item }
  | { kind: 'prepend'; head: Item; tail: OutcomeList<Item> }
  | { kind: 'concat'; parts: OutcomeList<Item>[] };

/** An empty outcome list, shared across outcomes so empty branches allocate nothing. */
export const EMPTY_LIST: OutcomeList<never> = { kind: 'empty' };

/** An outcome list containing one item. */
function singleList<Item>(item: Item): OutcomeList<Item> {
  return { item, kind: 'one' };
}

function joinLists<Item>(parts: OutcomeList<Item>[]): OutcomeList<Item> {
  if (parts.length === 0) {
    return EMPTY_LIST;
  }
  const [only] = parts;
  return parts.length === 1 && only ? only : { kind: 'concat', parts };
}

/** Flattens `list` into an array in exact pre-order without recursion so deep trees stay safe. */
export function collectList<Item>(list: OutcomeList<Item>): Item[] {
  const items: Item[] = [];
  const stack: OutcomeList<Item>[] = [list];
  while (stack.length > 0) {
    const node = stack.pop();
    if (!node) {
      continue;
    }
    switch (node.kind) {
      case 'empty': {
        break;
      }
      case 'one': {
        items.push(node.item);
        break;
      }
      case 'prepend': {
        items.push(node.head);
        if (node.tail.kind !== 'empty') {
          stack.push(node.tail);
        }
        break;
      }
      case 'concat': {
        for (let index = node.parts.length - 1; index >= 0; index -= 1) {
          const part = node.parts[index];
          if (part && part.kind !== 'empty') {
            stack.push(part);
          }
        }
        break;
      }
      // No default
    }
  }
  return items;
}

/** What becomes of an entry and everything inside it. */
export interface Outcome {
  /** How it leaves its folder entirely, if it does: to the Trash, or moved out. */
  leaves: 'move' | 'trash' | null;
  /** Where this entry moves when `leaves === 'move'`, so attachments read it in O(1). */
  moveTo: string | null;
  /** The entry's own row, if it produced one, so attachments attach to it in O(1). */
  ownRow: TrashRow | null;
  /** The entries to trash, none inside another. */
  targets: OutcomeList<string>;
  moves: OutcomeList<TrashMove>;
  rows: OutcomeList<TrashRow>;
  /** What goes to the Trash. */
  counts: TrashCounts;
  /** What moves out instead. */
  rescued: TrashCounts;
  /** Conflict rows, for the matching folder they are inside, which counts them. */
  conflicts: number;
}

/** Returns an outcome where the entry stays: nothing goes to the Trash or moves out. */
export function keepInPlace(): Outcome {
  return {
    conflicts: 0,
    counts: noCounts(),
    leaves: null,
    moveTo: null,
    moves: EMPTY_LIST,
    ownRow: null,
    rescued: noCounts(),
    rows: EMPTY_LIST,
    targets: EMPTY_LIST,
  };
}

/** `entry` going to the Trash as one, with what is inside it. */
export function trashed(entry: TrashEntry, inside = noCounts()): Outcome {
  return {
    ...keepInPlace(),
    counts: addCounts(countOf(entry), inside),
    leaves: 'trash',
    targets: singleList(entry.id),
  };
}

/** `entry` moving into the folder `to`, with everything inside it. */
export function moved(entry: TrashEntry, to: string): Outcome {
  return {
    ...keepInPlace(),
    leaves: 'move',
    moveTo: to,
    moves: singleList({ id: entry.id, to }),
    rescued: countOf(entry),
  };
}

/** What becomes of each of `outcomes`, together. */
export function merged(outcomes: Outcome[]): Omit<Outcome, 'leaves' | 'moveTo' | 'ownRow'> {
  const counts = noCounts();
  const rescued = noCounts();
  let conflicts = 0;
  const moves: OutcomeList<TrashMove>[] = [];
  const rows: OutcomeList<TrashRow>[] = [];
  const targets: OutcomeList<string>[] = [];
  for (const outcome of outcomes) {
    addCountsInto(counts, outcome.counts);
    addCountsInto(rescued, outcome.rescued);
    conflicts += outcome.conflicts;
    if (outcome.moves.kind !== 'empty') {
      moves.push(outcome.moves);
    }
    if (outcome.rows.kind !== 'empty') {
      rows.push(outcome.rows);
    }
    if (outcome.targets.kind !== 'empty') {
      targets.push(outcome.targets);
    }
  }
  return {
    conflicts,
    counts,
    moves: joinLists(moves),
    rescued,
    rows: joinLists(rows),
    targets: joinLists(targets),
  };
}

/** What becomes of a folder's contents. */
export interface FolderContents extends Outcome {
  /** Everything inside leaves. */
  whole: boolean;
  /** Something inside leaves, other than files that only go with the folder. */
  anything: boolean;
  /** Files that go only if the folder does, as an AppleDouble file of nothing here. */
  clutter: TrashCounts;
}

/** `folder` going to the Trash with its contents if they all leave, or else what of them does. */
export function withContents(folder: TrashEntry, contents: FolderContents): Outcome {
  const outcome: Outcome = {
    conflicts: contents.conflicts,
    counts: contents.counts,
    leaves: null,
    moveTo: null,
    moves: contents.moves,
    ownRow: null,
    rescued: contents.rescued,
    rows: contents.rows,
    targets: contents.targets,
  };
  if (!contents.whole) {
    return outcome;
  }
  const inside = addCounts(contents.counts, contents.clutter);
  return {
    ...outcome,
    counts: addCounts(countOf(folder), inside),
    leaves: 'trash',
    targets: singleList(folder.id),
  };
}

/** `outcome`, shown first as `row`. */
export function withRow(outcome: Outcome, row: TrashRow): Outcome {
  const rows: OutcomeList<TrashRow> =
    outcome.rows.kind === 'empty'
      ? singleList(row)
      : { head: row, kind: 'prepend', tail: outcome.rows };
  return { ...outcome, ownRow: row, rows };
}
