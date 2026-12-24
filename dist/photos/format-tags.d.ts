import type { OpenNewPhoto } from '#photos/new-photo-file';
import { type NewPhotoMetadata } from '#photos/photo-format';
import { type FileTags, type TagChanges } from '#tags';
/** Whether this package reads and writes the tags of `photo`, by its extension. */
export declare function canTagPhoto(photo: string): boolean;
/** Refuses a file whose name isn't a photo's, such as a camera's raw file, which may be a TIFF. */
export declare function refuseOtherExtensions(photo: string): void;
/** The tags `photo` keeps in its XMP. */
export declare function readFormatTags(photo: string): Promise<FileTags>;
/** What the metadata of a photo whose XMP is `packet` becomes with `changes`. */
export declare function metadataWith(packet: string | null, changes: TagChanges): NewPhotoMetadata;
/** Writes the photo `source` with `changes` made to its tags to `target`, and checks its tags. */
export declare function writeFormatTags({ source, target }: OpenNewPhoto, changes: TagChanges): Promise<void>;
