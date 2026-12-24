import { type NewPhotoFiles } from '#photos/new-photo-file';
import { type FileTags, type TagChanges, type TagOptions } from '#tags';
/**
 * The tags the photo keeps in its XMP. Keywords and ratings that other programs keep only in EXIF
 * or IPTC are not among them.
 */
export declare function readPhotoTags(photo: string, { exifTool }?: TagOptions): Promise<FileTags>;
/** A photo to write anew with other tags. */
export interface NewPhoto extends NewPhotoFiles, TagOptions {
    /** The tags to change; what is left out stays as it is. */
    changes: TagChanges;
}
/**
 * Writes a new photo at `newFile`, which must not exist yet and can have any name. If that fails,
 * nothing is left there. It doesn't flush the new file.
 */
export declare function writeNewPhoto(newPhoto: NewPhoto): Promise<void>;
/**
 * Writes the new photo over whatever `newFile`, which must be there, holds, and keeps what the
 * system keeps about that file.
 */
export declare function refillNewPhoto(newPhoto: NewPhoto): Promise<void>;
