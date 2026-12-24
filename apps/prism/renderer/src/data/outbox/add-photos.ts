import { mainProcessErrorMessage } from '@prism/shared';

/** What adding photos did, for the window to say: nothing picked, added, or why it failed. */
export type AddPhotosOutcome =
  | { kind: 'none' }
  | { kind: 'added'; added: number; skipped: string[] }
  | { kind: 'failed'; error: string };

/**
 * Asks which photos and videos to add to the folder `folderId` of a library on a host, and adds
 * them to its outbox, where they show at once and wait to upload.
 */
export async function addPhotos(folderId: string): Promise<AddPhotosOutcome> {
  try {
    const result = await globalThis.app.outbox.addPhotos(folderId);
    return result ? { ...result, kind: 'added' } : { kind: 'none' };
  } catch (error) {
    return { error: mainProcessErrorMessage(error), kind: 'failed' };
  }
}

/**
 * What to tell the user after adding photos, or `null` when there is nothing to say: the photos
 * show in their folder, and the activity panel counts them until they have uploaded.
 */
export function addPhotosMessage(outcome: AddPhotosOutcome): string | null {
  switch (outcome.kind) {
    case 'none': {
      return null;
    }
    case 'failed': {
      return outcome.error;
    }
    case 'added': {
      const { skipped } = outcome;
      if (skipped.length === 0) {
        return null;
      }
      const names = skipped.length <= 3 ? skipped.join(', ') : `${skipped.length} files`;
      return `Left out ${names}: Prism adds only photos and videos.`;
    }
    default: {
      return outcome satisfies never;
    }
  }
}
