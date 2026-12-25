import { lookAtPhotoFile } from '#disk/media-file';
import type { PhotoFile, ReadDetails, UnreadPhoto } from '@prism/catalog';
import { readExif } from '@prism/media';
import { fileOfEntry } from '@prism/shared/entry-files';

/**
 * The photo's file as its folder's read listed it, or `null` if that read could not look at it.
 * The catalog finds details it kept, or was handed over, of the same file by these values.
 */
export function fileAsListed(root: string, photo: UnreadPhoto): PhotoFile | null {
  const { id, size, modifiedMs } = photo;
  if (size === null || modifiedMs === null) {
    return null;
  }
  return { file: fileOfEntry(root, id), id, inode: photo.inode ?? '0', modifiedMs, size };
}

/**
 * Reads the details of `photo` from its file in `root`. They are stored against the file as its
 * folder's read listed it, so the file is not looked at first: a look is a trip across a network
 * share, and the share's speed limits how fast photos are read. Only a file that read could not
 * look at is looked at now.
 *
 * A file changed after its folder was read has the details of its new contents stored against its
 * old size and time. The next read of its folder lists the new size or time, which marks its
 * details unread, so it is read again: on launch for a folder whose times moved, at once for a
 * change the watcher sees, and at the weekly full read otherwise.
 */
export async function readDetailsFromDisk(root: string, photo: UnreadPhoto): Promise<ReadDetails> {
  const file = fileAsListed(root, photo) ?? (await lookAtPhotoFile(root, photo.id));
  return { ...file, exif: await readExif(file.file) };
}
