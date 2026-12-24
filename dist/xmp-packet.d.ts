/** The namespaces of the properties this module reads and writes. */
declare const NAMESPACES: {
    readonly dc: readonly ['http://purl.org/dc/elements/1.1/'];
    readonly microsoftPhoto: readonly ['http://ns.microsoft.com/photo/1.0', 'http://ns.microsoft.com/photo/1.0/'];
    readonly prismSite: readonly ['https://github.com/subwai/prism/ns/site/1.0/'];
    readonly xmp: readonly ['http://ns.adobe.com/xap/1.0/'];
};
type Namespace = keyof typeof NAMESPACES;
/** A property: its namespace, the prefix to bind it to if the packet has none, and its name. */
export interface Property {
    namespace: Namespace;
    prefix: string;
    name: string;
}
/** `xmp:Rating`, the stars from 1 to 5. */
export declare const RATING: Property;
/**
 * The rating as Windows' percentage, which ExifTool calls `XMP-microsoft:RatingPercent`: in the
 * packet it is `MicrosoftPhoto:Rating`, under Microsoft's namespace rather than XMP's.
 */
export declare const RATING_PERCENT: Property;
/** How many liked, disliked and viewed a file on its site, the share who liked it, and when. */
export declare const SITE_LIKE_COUNT: Property;
export declare const SITE_DISLIKE_COUNT: Property;
export declare const SITE_VIEW_COUNT: Property;
export declare const SITE_APPROVAL_PERCENT: Property;
export declare const SITE_COUNTED_AT: Property;
/** The value of `property` in `packet`, as written, or `undefined` if it has none. */
export declare function readValue(packet: string, { namespace, name }: Property): string | undefined;
/**
 * `packet` with `property` set to `value`, or with `null` taken out. `value` is a number or a
 * date, which needs no escaping. A packet that already says so comes back as it is, so an edit
 * that changes nothing writes nothing.
 */
export declare function withValue(packet: string, property: Property, value: number | string | null): string;
/** The keywords `packet` keeps in `dc:subject`, a list of them in an `rdf:Bag`. */
export declare function readSubjects(packet: string): string[];
/** A packet with no properties, to which an edit adds them. */
export declare function emptyPacket(): string;
/**
 * The text of the packet in `bytes`, UTF-8, without the zero bytes some apps pad it with, or
 * `null` if it isn't an XMP packet.
 */
export declare function decodePacket(bytes: Buffer): string | null;
/**
 * `packet` as exactly `length` bytes of UTF-8, or `null` if it doesn't fit. The whitespace
 * before its end grows or shrinks where it starts, right after the text, and keeps at least one
 * character, so everything from there to the end of the packet stays where it was, and an edit
 * changes only the bytes from its first change to where the whitespace starts.
 */
export declare function encodePacket(packet: string, length: number): Buffer | null;
/** `packet` as UTF-8, with 2 KB of whitespace before its end, so later edits fit in place. */
export declare function encodePacketWithRoom(packet: string): Buffer;
export {};
