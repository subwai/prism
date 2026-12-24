import type { Box } from '#iso-bmff';
import { type ByteRun } from '#photos/heif/item-content';
import type { Item } from '#photos/heif/item-list';
import { type PhotoItems } from '#photos/heif/photo-items';
/** Refuses a photo that may hold a place in the file that isn't known here. */
export declare function refuseUnknownBoxes(fileBoxes: Box[], { boxes }: PhotoItems): void;
/** Refuses a photo in which an item is partly in the `meta` box itself or past the end of the file. */
export declare function refuseMisplacedItems(fileSize: number, photo: PhotoItems): void;
/** Refuses to change `runs`, the content of `item`, if another item has some of the same bytes. */
export declare function refuseSharedBytes(photo: PhotoItems, item: Item, runs: ByteRun[]): void;
