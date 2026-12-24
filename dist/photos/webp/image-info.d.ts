/** What a simple WebP's image says of itself. */
export interface ImageInfo {
    width: number;
    height: number;
    hasAlpha: boolean;
}
/** The size of a lossy image, from the header of its one frame. */
export declare function readLossyImageInfo(content: Buffer): ImageInfo;
/** The size of a lossless image, and whether it has transparency, from its header. */
export declare function readLosslessImageInfo(content: Buffer): ImageInfo;
