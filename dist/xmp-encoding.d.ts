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
/** Whether `packet` is marked `end="r"`, as not to be edited where it is. */
export declare function isReadOnlyPacket(packet: string): boolean;
/** `packet` marked as one that can be edited where it is, if it was marked otherwise. */
export declare function asWritablePacket(packet: string): string;
/** `packet` as UTF-8, with 2 KB of whitespace before its end, so later edits fit in place. */
export declare function encodePacketWithRoom(packet: string): Buffer;
/**
 * `packet` as UTF-8 for a place that can't be edited where it is, such as a PNG chunk, whose
 * checksum covers it: with no room for edits, and marked `end="r"`, read-only, as XMP asks.
 */
export declare function encodeReadOnlyPacket(packet: string): Buffer;
