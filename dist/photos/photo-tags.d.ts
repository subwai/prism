import { type NewPhotoMetadata } from '#photos/photo-format';
import { type FileTags, type TagChanges } from '#tags';
/** Whether this package reads and writes the tags of `photo`, by its extension. */
export declare function canTagPhoto(photo: string): boolean;
/** Refuses a file whose name isn't a photo's, such as a camera's raw file, which may be a TIFF. */
export declare function refuseOtherExtensions(photo: string): void;
/**
 * The tags the photo keeps in its XMP. Keywords and ratings that other programs keep only in EXIF
 * or IPTC are not among them.
 */
export declare function readPhotoTags(photo: string): Promise<FileTags>;
/** What the metadata of a photo whose XMP is `packet` becomes with `changes`. */
export declare function metadataWith(packet: string | null, changes: TagChanges): NewPhotoMetadata;
/** A photo to write anew with other tags. */
export interface NewPhoto {
    /** The photo as it is, which is only read. Its extension must be a photo's, of any kind. */
    photo: string;
    /** Where the new photo goes, which must not exist yet. Its name can be anything. */
    newFile: string;
    /** The tags to change; what is left out stays as it is. */
    changes: TagChanges;
}
/**
 * Writes a new photo at `newFile` that is `photo` with `changes` made to its tags, and reads its
 * tags back. Everything but its metadata is copied byte for byte. Rejects with a `TagsError` for a
 * photo it can't change safely, leaving nothing at `newFile`. It doesn't flush the new file.
 */
export declare function writeNewPhotoWithTags(newPhoto: NewPhoto): Promise<void>;
