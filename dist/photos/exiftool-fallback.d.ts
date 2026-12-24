import { type NewPhoto } from '#photos/photo-tags';
import { type FileTags } from '#tags';
/** Where ExifTool is: its path, or its name if the system knows where it is. */
export interface ExifToolFallback {
    exifTool: string;
}
/** Reads the photo's tags as `readPhotoTags` does, or with ExifTool if that refuses the photo. */
export declare function readPhotoTagsWithFallback(photo: string, fallback: ExifToolFallback): Promise<FileTags>;
/**
 * Writes a new photo as `writeNewPhotoWithTags` does, or with ExifTool if that refuses the photo.
 * Either way the new photo's tags are read back, and nothing is left at `newFile` if it fails.
 */
export declare function writeNewPhotoWithFallback({ exifTool, ...newPhoto }: NewPhoto & ExifToolFallback): Promise<void>;
