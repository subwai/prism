/** A run of bytes of an item's content. */
interface Extent {
    /** Where it starts, counted from the start of what holds it. */
    offset: number;
    length: number;
}
/** Where an item's content is. */
export interface ItemLocation {
    /** The item's number. */
    id: number;
    /** What holds it: the file, or the `idat` box beside this one, for a few bytes of content. */
    holder: 'file' | 'idat';
    /** Its runs of bytes, which make up its content one after another. */
    extents: Extent[];
}
/** What an `iloc` box holds. */
export interface ItemLocations {
    /** 0, 1 or 2. Version 0 knows no `idat`, and only version 2 has room for numbers over 65,535. */
    version: number;
    locations: ItemLocation[];
}
/** What the `iloc` box with `content` holds. */
export declare function readItemLocations(content: Buffer): ItemLocations;
/**
 * An `iloc` box holding `locations`, always in the form iPhones write, whatever form the photo's own
 * had: 4 bytes for each offset and length, and whole offsets, with no base. A place then has one
 * way to be written, and always fits, but for a photo over 4 GB, which is refused. The length of the
 * box depends only on how many items and extents there are, not on where they are.
 */
export declare function encodeItemLocations({ locations, version }: ItemLocations): Buffer;
export {};
