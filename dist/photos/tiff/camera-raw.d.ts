import { type TiffDirectory } from '#photos/tiff/tiff-directories';
import type { WindowedFile } from '#windowed-file';
/** Refuses a file that says right after its header that it is a camera's raw file. */
export declare function refuseRawSignature(file: WindowedFile): Promise<void>;
/** Refuses the TIFF whose pages are `pages` if one, or another version of the first, is raw. */
export declare function refuseRawImages(file: WindowedFile, pages: TiffDirectory[]): Promise<void>;
