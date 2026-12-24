/**
 * The rules the primary follows when notes from different devices touch the same thing. They
 * are fixed and need no person to decide, so every machine reaches the same result:
 *
 * - Two ratings of one photo: the later wins.
 * - A keyword added on one device and removed on another: the later wins, keyword by keyword.
 * - Two renames of one file or folder: the later wins.
 * - Two ratings of one folder: the later wins.
 * - A rename or add to a name already taken: the second becomes "name (2)".
 * - An edit and a Trash run: Trash wins, and a rating or keyword is kept for Put Back.
 * - A Trash run whose scope now covers other files than it planned: the note is set aside.
 *
 * "Later" is by the notes' hybrid clock times, with the device ID breaking ties (see `clock/`).
 * The rules are part of the note format version: changing one means a new `NOTE_FORMAT_VERSION`.
 */
import { type ClockStamp, compareClockStamps } from '#clock/hybrid-clock';
import type { NoteEdit } from '#notes/note-schema';
import { hashTrashPlan } from '#notes/trash-plan-hash';

export type EditDecision =
  /** Write the edit. */
  | { kind: 'apply' }
  /**
   * The file or folder is in Prism's Trash. Trash wins, so it stays there, but the edit is
   * still written to it, so Put Back brings it back with the edit.
   */
  | { kind: 'apply-in-trash' }
  /** A later edit to the same value was already applied, so this one changes nothing. */
  | { kind: 'superseded'; laterEdit: ClockStamp };

/**
 * Decides an edit of one value: a photo's rating, one keyword on a photo, a file's or folder's
 * name, or a folder's rating. The later edit wins; an edit to something in the Trash is kept.
 */
export function decideEdit(options: {
  /** The note's time and device. A note itself can be passed. */
  edit: ClockStamp;
  /** Whether the edited file or folder is in Prism's Trash now. */
  isInTrash: boolean;
  /** The time and device of the last edit applied to the same value, or `null` if none was. */
  lastApplied: ClockStamp | null;
}): EditDecision {
  const { edit, isInTrash, lastApplied } = options;
  if (lastApplied !== null && compareClockStamps(edit, lastApplied) <= 0) {
    return {
      kind: 'superseded',
      laterEdit: { clock: lastApplied.clock, deviceId: lastApplied.deviceId },
    };
  }
  return isInTrash ? { kind: 'apply-in-trash' } : { kind: 'apply' };
}

/** Free names tried for a taken one, from "name (2)" up, before giving up. */
const MAX_NAME_ATTEMPTS = 10_000;

/**
 * Returns `desiredName` if it is free, or else the first free "name (2)", "name (3)"… with the
 * number before the extension, as in `IMG_0001 (2).jpg`. Nothing is ever written over.
 *
 * `isNameTaken` should compare names as the disk does, ignoring case and Unicode form (see the
 * match keys in `paths/`), and should not count the very file or folder being renamed.
 */
export function chooseFreeName(options: {
  desiredName: string;
  isNameTaken: (name: string) => boolean;
}): string {
  const { desiredName, isNameTaken } = options;
  if (!isNameTaken(desiredName)) {
    return desiredName;
  }
  const { extension, stem } = splitExtension(desiredName);
  for (let number = 2; number <= MAX_NAME_ATTEMPTS; number += 1) {
    const candidate = `${stem} (${number})${extension}`;
    if (!isNameTaken(candidate)) {
      return candidate;
    }
  }
  throw new Error(`No free name for "${desiredName}" after ${MAX_NAME_ATTEMPTS} tries.`);
}

/**
 * Splits a name before its last dot. A name whose only dot is its first character, such as
 * `.hidden`, has no extension.
 */
function splitExtension(name: string): { extension: string; stem: string } {
  const dotIndex = name.lastIndexOf('.');
  if (dotIndex <= 0) {
    return { extension: '', stem: name };
  }
  return { extension: name.slice(dotIndex), stem: name.slice(0, dotIndex) };
}

/** How many paths a Trash plan difference lists by name; the rest are only counted. */
const MAX_LISTED_DIFFERENCES = 20;

/** Paths that differ between a Trash plan and the scope's expansion now. */
export interface PathDifference {
  count: number;
  /** Up to 20 of them, in the order found, to show the user. */
  examples: readonly string[];
}

export type TrashPlanCheck =
  /** Expanding the scope now gives exactly the planned entries. */
  | { kind: 'matches' }
  /**
   * Expanding the scope now gives other entries than were planned, so the note is set aside and
   * shown to the user, never applied.
   */
  | {
      kind: 'set-aside';
      /** Planned, but the scope no longer covers them. */
      missingNow: PathDifference;
      /** Covered by the scope now, but not planned. */
      newSincePlan: PathDifference;
    };

/**
 * Compares a Trash note's plan with what its scope covers now, by exact path. Any difference
 * sets the note aside.
 */
export function checkTrashPlan(options: {
  /** The exact paths the scope covers now, as the primary expanded it. */
  expandedPaths: readonly string[];
  trash: Extract<NoteEdit, { kind: 'trash' }>;
}): TrashPlanCheck {
  const { expandedPaths, trash } = options;
  if (hashTrashPlan(expandedPaths) === trash.planHash) {
    return { kind: 'matches' };
  }
  const plannedPaths = trash.plannedEntries.map((entry) => entry.path);
  return {
    kind: 'set-aside',
    missingNow: findPathsNotIn(plannedPaths, new Set(expandedPaths)),
    newSincePlan: findPathsNotIn(expandedPaths, new Set(plannedPaths)),
  };
}

function findPathsNotIn(paths: readonly string[], others: ReadonlySet<string>): PathDifference {
  const examples: string[] = [];
  let count = 0;
  for (const path of paths) {
    if (others.has(path)) {
      continue;
    }
    count += 1;
    if (examples.length < MAX_LISTED_DIFFERENCES) {
      examples.push(path);
    }
  }
  return { count, examples };
}
