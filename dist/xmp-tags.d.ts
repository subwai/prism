import { type FileTags, type TagChanges } from '#tags';
/** The tags `packet` keeps, or none if there is no packet. */
export declare function readXmpTags(packet: string | null): FileTags;
/** Whether `packet` keeps any of the tags this package writes. */
export declare function holdsXmpTags(packet: string): boolean;
/** `packet` with `rating` set, and marked as a site's or not; `undefined` leaves it as it is. */
export declare function withXmpRating(packet: string, { rating, source }: TagChanges): string;
/** `packet` with every change of `changes` made, and the rest of it as it was. */
export declare function withXmpTags(packet: string, changes: TagChanges): string;
