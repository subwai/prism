import { addCounts, addCountsInto, countOf, noCounts } from '#services/trash/counts';
import type { Decided } from '#services/trash/decisions';
import { type PlanEntry, trashEntry } from '#services/trash/plan-entry';
import type { TrashCounts, TrashEntry, TrashMove, TrashReason, TrashRow } from '@prism/shared';

/** Plain output arrays accumulated in linear time across one Trash plan walk. */
export interface PlanOutput {
  moves: TrashMove[];
  /** Slots may stay `null` when a non-matching folder turns out not to be empty; filtered once at the root. */
  rows: (TrashRow | null)[];
  targets: string[];
}

/** What becomes of an entry and everything inside it. */
export interface Outcome {
  /** How it leaves its folder entirely, if it does: to the Trash, or moved out. */
  leaves: 'move' | 'trash' | null;
  /** Where it moves when `leaves === 'move'`, so its attachments move beside it. */
  moveTo?: string;
  /** The entry's own row, if it produced one, so its attachments record themselves on it. */
  row?: TrashRow;
  /** What goes to the Trash. */
  counts: TrashCounts;
  /** What moves out instead. */
  rescued: TrashCounts;
  /** Conflict rows, for the matching folder they are inside, which counts them. */
  conflicts: number;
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

/** Returns an outcome where the entry stays: nothing goes to the Trash or moves out. */
export function keepInPlace(): Outcome {
  return { conflicts: 0, counts: noCounts(), leaves: null, rescued: noCounts() };
}

/** `entry` going to the Trash as one, recording it in `output.targets`. */
export function trashed(output: PlanOutput, entry: TrashEntry, inside = noCounts()): Outcome {
  output.targets.push(entry.id);
  return {
    conflicts: 0,
    counts: addCounts(countOf(entry), inside),
    leaves: 'trash',
    rescued: noCounts(),
  };
}

/** `entry` moving into the folder `to`, recording the move in `output.moves`. */
export function moved(output: PlanOutput, entry: TrashEntry, to: string): Outcome {
  output.moves.push({ id: entry.id, to });
  return {
    conflicts: 0,
    counts: noCounts(),
    leaves: 'move',
    moveTo: to,
    rescued: countOf(entry),
  };
}

/** Combines the counts and conflicts of `outcomes` in place without copying lists. */
export function merged(outcomes: Outcome[]): Outcome {
  const counts = noCounts();
  const rescued = noCounts();
  let conflicts = 0;
  for (const outcome of outcomes) {
    addCountsInto(counts, outcome.counts);
    addCountsInto(rescued, outcome.rescued);
    conflicts += outcome.conflicts;
  }
  return { conflicts, counts, leaves: null, rescued };
}

/**
 * `folder` going to the Trash with its contents if they all leave (collapsing the descendant
 * targets pushed since `targetsStart` into `folder.id`), or else keeping what of them leaves.
 */
export function withContents(
  output: PlanOutput,
  folder: TrashEntry,
  contents: FolderContents,
  targetsStart: number,
): Outcome {
  const outcome: Outcome = {
    conflicts: contents.conflicts,
    counts: contents.counts,
    leaves: null,
    rescued: contents.rescued,
  };
  if (!contents.whole) {
    return outcome;
  }
  output.targets.length = targetsStart;
  output.targets.push(folder.id);
  const inside = addCounts(contents.counts, contents.clutter);
  return { ...outcome, counts: addCounts(countOf(folder), inside), leaves: 'trash' };
}

/** Reserves a slot in `output.rows` so a folder's row appears ahead of its descendants' rows. */
export function reserveRow(output: PlanOutput): number {
  const slot = output.rows.length;
  output.rows.push(null);
  return slot;
}

/** What `rowOf` puts on an entry's row. */
interface RowFields extends Partial<Pick<TrashRow, 'conflicts' | 'rescueTo'>> {
  /** Why the entry is listed. */
  reason: TrashReason;
  decided: Decided;
  /** What leaves with the entry, which the row counts. */
  outcome: Outcome;
}

/** The row the window shows for `entry`. */
export function rowOf(entry: PlanEntry, { decided, outcome, ...fields }: RowFields): TrashRow {
  const row = { attachments: [], conflicts: 0, contents: outcome.counts, entry: trashEntry(entry) };
  return { ...row, ...decided, ...fields };
}

/** Records `row` at `slot` (or appends it if omitted) and attaches it to `outcome`. */
export function withRow(
  output: PlanOutput,
  outcome: Outcome,
  row: TrashRow,
  slot?: number,
): Outcome {
  if (slot === undefined) {
    output.rows.push(row);
  } else {
    output.rows[slot] = row;
  }
  return { ...outcome, row };
}
