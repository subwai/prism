import { readTagsWithExifTool, writeTagsWithExifTool } from '#photos/exiftool';
import { readFormatTags, refuseOtherExtensions, writeFormatTags } from '#photos/format-tags';
import { fillNewPhotoFile, type NewPhotoFiles } from '#photos/new-photo-file';
import { type FileTags, refuseInvalidChanges, type TagChanges, type TagOptions } from '#tags';
import { TagsError } from '#tags-error';
import { emptyPacket } from '#xmp-packet';
import { withXmpTags } from '#xmp-tags';
import { open, rm, stat } from 'node:fs/promises';

// A photo's tags are in its XMP. Most kinds of photo have no room in them for a longer packet, so
// a change makes a new photo beside the old one, which then takes its place. `replace-photo.ts`
// does both. Prism only has the new photo made here, and puts it in place itself.

/** A photo this package refused, and the ExifTool that may still handle it. */
interface RefusedPhoto {
  /** What this package threw. Only a `TagsError` is about the photo. */
  error: unknown;
  exifTool: string | undefined;
}

/**
 * Has ExifTool do what this package refused, if there is an ExifTool. If it can't either, the
 * `TagsError` gives both reasons. Any other error, such as a missing file's, is passed on.
 */
async function retryWithExifTool<Result>(
  { error, exifTool }: RefusedPhoto,
  withExifTool: (exifTool: string) => Promise<Result>,
): Promise<Result> {
  if (!(error instanceof TagsError) || exifTool === undefined) {
    throw error;
  }
  try {
    return await withExifTool(exifTool);
  } catch (retryError) {
    if (!(retryError instanceof TagsError)) {
      throw retryError;
    }
    const message = `${error.message} ExifTool couldn’t do it either: ${retryError.message}`;
    throw new TagsError(message, { cause: retryError });
  }
}

/**
 * The tags the photo keeps in its XMP. Keywords and ratings that other programs keep only in EXIF
 * or IPTC are not among them.
 */
export async function readPhotoTags(
  photo: string,
  { exifTool }: TagOptions = {},
): Promise<FileTags> {
  refuseOtherExtensions(photo);
  try {
    return await readFormatTags(photo);
  } catch (error) {
    return retryWithExifTool({ error, exifTool }, (program) =>
      readTagsWithExifTool(photo, program),
    );
  }
}

/** A photo to write anew with other tags. */
export interface NewPhoto extends NewPhotoFiles, TagOptions {
  /** The tags to change; what is left out stays as it is. */
  changes: TagChanges;
}

/**
 * Fills `newFile`, which must be there, with `photo` with `changes` made to its tags, and reads
 * its tags back. Everything but its metadata is copied byte for byte, unless ExifTool writes it.
 * Rejects with a `TagsError` for a photo that can't be changed safely.
 */
export async function fillNewPhoto({ changes, exifTool, ...files }: NewPhoto): Promise<void> {
  // What no photo can take is refused here, as ExifTool couldn't write it either.
  refuseOtherExtensions(files.photo);
  refuseInvalidChanges(changes);
  // This refuses keywords that XMP can't hold.
  withXmpTags(emptyPacket(), changes);
  try {
    await fillNewPhotoFile(files, (opened) => writeFormatTags(opened, changes));
  } catch (error) {
    await retryWithExifTool({ error, exifTool }, (program) =>
      writeTagsWithExifTool(files, changes, program),
    );
  }
}

/**
 * Writes a new photo at `newFile`, which must not exist yet and can have any name, as
 * `fillNewPhoto` does. If that fails, nothing is left there. It doesn't flush the new file.
 */
export async function writeNewPhoto(newPhoto: NewPhoto): Promise<void> {
  const { newFile, photo } = newPhoto;
  const { mode } = await stat(photo);
  // `wx` fails if the file exists, so nothing is ever written over.
  const created = await open(newFile, 'wx');
  try {
    // The photo's permissions, whatever the program's own defaults are.
    await created.chmod(mode).finally(() => created.close());
    await fillNewPhoto(newPhoto);
  } catch (error) {
    await rm(newFile, { force: true });
    throw error;
  }
}
