import { requireEntryId } from '#photos/validate';
import type { PhotoLibrary } from '#photos/worker/library/library';
import { readFileInfo } from '@prism/media';
import type { FileInfoGroup } from '@prism/shared';

/**
 * Every field the photo or video `entryId` holds in its file, for the viewer's Info panel. The
 * user asks for one at a time, for the photo on screen, so it reads the file at once rather than
 * waiting its turn in the scheduler. While the share is offline it fails at once, as opening the
 * original does, rather than waiting a minute for the share to answer.
 */
export async function fileInfoOf(library: PhotoLibrary, entryId: string): Promise<FileInfoGroup[]> {
  requireEntryId(entryId);
  return readFileInfo(await library.original(entryId));
}
