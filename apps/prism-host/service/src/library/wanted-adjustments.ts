import type { PhotoLibrary } from '@prism/library';
import type { ActiveAdjustments } from '@prism/media';

/**
 * The edits that `adjustmentsHash` names for the photo `entryId`, or `null` when it is to be shown
 * without any. Throws if the photo has other edits by now: what is made of it is kept under a name
 * that includes the hash, and would show the wrong edits under it for good.
 */
export async function wantedAdjustments(
  library: Pick<PhotoLibrary, 'adjustmentsOf'>,
  entryId: string,
  adjustmentsHash: string | null | undefined,
): Promise<ActiveAdjustments | null> {
  if (!adjustmentsHash) {
    return null;
  }
  const adjustments = await library.adjustmentsOf(entryId);
  if (adjustments?.hash !== adjustmentsHash) {
    throw new Error('The photo’s edits changed since it was asked for.');
  }
  return adjustments;
}
