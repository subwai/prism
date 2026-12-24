import { showPinnedFolders } from '#data/activity/activity-store';
import { mainProcessErrorMessage } from '@prism/shared';

/** What pinning or unpinning a folder did: done, or why it failed, for the window to say. */
export type PinFolderOutcome = { kind: 'done' } | { kind: 'failed'; error: string };

/**
 * Pins the folder `folderId` of a library on a host, so this Mac keeps its originals, or unpins
 * it, so their copies are deleted. The activity panel then shows the copies being downloaded.
 */
export async function pinFolder(folderId: string, isPinned: boolean): Promise<PinFolderOutcome> {
  try {
    showPinnedFolders(await globalThis.app.pinnedOriginals.setFolderPinned(folderId, isPinned));
    return { kind: 'done' };
  } catch (error) {
    return { error: mainProcessErrorMessage(error), kind: 'failed' };
  }
}
