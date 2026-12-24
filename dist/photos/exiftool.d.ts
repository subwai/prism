import type { NewPhotoFiles, NewPhotoFileWriter } from '#photos/new-photo-file';
import { type FileTags, type TagChanges } from '#tags';
/** Reads the photo's tags with ExifTool, whose path or name is `exifTool`. */
export declare function readTagsWithExifTool(photo: string, exifTool: string): Promise<FileTags>;
/**
 * Has ExifTool write the photo with `changes` made to its tags to the new file `writeNewFile` opens,
 * and checks its tags.
 */
export declare function writeTagsWithExifTool({ changes, exifTool, files }: {
    changes: TagChanges;
    exifTool: string;
    files: NewPhotoFiles;
}, writeNewFile: NewPhotoFileWriter): Promise<void>;
