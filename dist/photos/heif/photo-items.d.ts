import type { Replacement } from '#file-replacements';
import { type Box } from '#iso-bmff';
import { type Item, type ItemReference } from '#photos/heif/item-list';
import { type ItemLocation } from '#photos/heif/item-locations';
import type { WindowedFile } from '#windowed-file';
/** A box in the `meta` box, with its content. */
export interface MetaBox extends Box {
    content: Buffer;
}
/** What a photo's `meta` box says of its items. */
export interface PhotoItems {
    /** The `meta` box itself. */
    meta: Box;
    /** The boxes in it, in order. */
    boxes: MetaBox[];
    /** Its box that lists the items. */
    itemList: MetaBox;
    /** Its box that says where they are. */
    itemLocations: MetaBox;
    /** Its box that says how they refer to each other, if any does. */
    itemReferences: MetaBox | null;
    /** The number of the item that is the photo itself, rather than a thumbnail or a depth map. */
    primaryId: number;
    items: Item[];
    references: ItemReference[];
    /** The version of the box that says where the items are. */
    locationsVersion: number;
    /** Where each item is, in the order of that box. */
    locations: ItemLocation[];
}
/** The one box of `type` in `boxes`, or `null` if there is none. */
export declare function boxOf(boxes: MetaBox[], type: string): MetaBox | null;
/** The one box of `type` in `boxes`, refused if there is none. */
export declare function requiredBoxOf(boxes: MetaBox[], type: string): MetaBox;
/** What the photo says of its items. A `meta` box near the start of the file takes one read. */
export declare function readPhotoItems(file: WindowedFile): Promise<PhotoItems>;
/** The item that is the photo's own XMP, or `null` if it has none. */
export declare function findXmpItem(photo: PhotoItems): Item | null;
/** The items that are the photo's own EXIF. */
export declare function findExifItems(photo: PhotoItems): Item[];
/** What puts `bytes` in the place of the whole of `box`. */
export declare function replacementOf({ end, start }: Box, bytes: Buffer): Replacement;
/** The numbers of the photo's groups of items, which count with the items' own. */
export declare function groupIdsOf({ boxes }: PhotoItems): number[];
