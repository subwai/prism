/**
 * The numbers of the tags in the first directory of the TIFF data `bytes`, which in a photo's
 * EXIF describes the main image, or `null` if `bytes` isn't laid out as TIFF.
 */
export declare function readFirstDirectoryTags(bytes: Buffer): Set<number> | null;
