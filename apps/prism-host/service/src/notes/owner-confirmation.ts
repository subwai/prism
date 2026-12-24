// A note that moves or renames many items at once, such as a Trash run or the rename of a large
// folder, waits for an owner to confirm it in the app, so one mistaken run on one device can't
// reshape the library on its own. This module only decides; the applier asks it for each note.

/**
 * How many items a note may move or rename before it waits for an owner: "about 500", as the
 * sync plan says. A note of exactly 500 goes ahead.
 */
export const OWNER_CONFIRMATION_LIMIT = 500;

/** What an owner said of a note, if anything yet. */
export type OwnerDecision = 'apply' | 'set-aside' | null;

/** Whether a note goes ahead; see each kind. */
export type OwnerGate =
  | { kind: 'go-ahead' }
  /** It moves or renames too many items, and no owner has answered yet. */
  | { kind: 'waiting-for-owner'; itemCount: number }
  /** An owner chose not to apply it. */
  | { kind: 'set-aside-by-owner' };

/**
 * Decides whether a note that moves or renames `itemCount` items goes ahead. An owner's word
 * settles it either way; without one, a note within the limit goes ahead.
 */
export function checkOwnerGate(options: {
  itemCount: number;
  /** Maximum items moved or renamed before waiting for an owner (default `OWNER_CONFIRMATION_LIMIT`). */
  limit?: number;
  ownerDecision: OwnerDecision;
}): OwnerGate {
  const { itemCount, limit = OWNER_CONFIRMATION_LIMIT, ownerDecision } = options;
  switch (ownerDecision) {
    case 'apply': {
      return { kind: 'go-ahead' };
    }
    case 'set-aside': {
      return { kind: 'set-aside-by-owner' };
    }
    case null: {
      return itemCount > limit ? { itemCount, kind: 'waiting-for-owner' } : { kind: 'go-ahead' };
    }
    default: {
      return ownerDecision satisfies never;
    }
  }
}
