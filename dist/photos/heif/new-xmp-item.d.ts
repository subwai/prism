import type { Replacement } from '#file-replacements';
import { type PhotoItems } from '#photos/heif/photo-items';
/**
 * A number no item has yet. It is higher than theirs, as ExifTool found that Apple's Preview
 * ignores an HDR photo's gain map if the items are not in order. The groups of items in a `grpl`
 * box have numbers too, which must not be an item's.
 */
export declare function newItemId(photo: PhotoItems): number;
/** What lists a new XMP item, numbered `id`, that describes the photo. */
export declare function newItemReplacements(photo: PhotoItems, id: number): Replacement[];
