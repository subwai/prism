import type { PhotoAdjustments } from '@prism/xmp-adjustments';

/** The edits made to a photo in Lightroom that Prism shows. */
export interface ActiveAdjustments {
  /** Names the edits: other edits have another hash. It is part of the photo's cache keys. */
  hash: string;
  /** The edits themselves. */
  settings: PhotoAdjustments;
}

/** What the catalog stores of a photo's edits. */
export interface StoredAdjustments {
  /** Names the edits, or `null` when there are none to show. */
  adjustmentsHash: string | null;
  /** The edits as JSON, or `null` when none were read. */
  adjustmentsJson: string | null;
}

/** The edits that `stored` holds, or `null` when the photo is shown as its file has it. */
export function activeAdjustments(stored: StoredAdjustments | null): ActiveAdjustments | null {
  if (!stored?.adjustmentsHash || stored.adjustmentsJson === null) {
    return null;
  }
  return {
    hash: stored.adjustmentsHash,
    settings: JSON.parse(stored.adjustmentsJson) as PhotoAdjustments,
  };
}
