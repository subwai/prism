/** The largest number an item has in the short forms of these boxes. */
export declare const MAX_SHORT_ID = 65535;
/** What the photo says an item is. */
export interface Item {
    /** Its number, which other boxes name it by. */
    id: number;
    /** Its four-letter type, such as `hvc1` or `Exif`, empty in the oldest form of the box. */
    type: string;
    /** The media type of an item of type `mime`, such as `application/rdf+xml`. */
    contentType: string;
    /** How the item is compressed, such as `deflate`, or empty if it isn't. */
    contentEncoding: string;
    isEncrypted: boolean;
}
/** That one item refers to others. */
export interface ItemReference {
    /** What the reference means, such as `cdsc`: the item describes the others. */
    type: string;
    from: number;
    to: number[];
}
export declare function isXmp({ contentType, type }: Item): boolean;
/** The item the `infe` box with `content` lists. */
export declare function readItem(content: Buffer): Item;
/** An `infe` box that lists item `id` as XMP, hidden, as it isn't an image to show. */
export declare function encodeXmpItem(id: number): Buffer;
/** The reference of `type` whose box has `content`, in an `iref` box of `version`. */
export declare function readReference(type: string, content: Buffer, version: number): ItemReference;
/** The box that says what `reference` does, for an `iref` box of `version`. */
export declare function encodeReference({ from, to, type }: ItemReference, version: number): Buffer;
