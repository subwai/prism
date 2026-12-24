/** An entry of an Xtra box: its name and its bytes, whole, so an entry left alone is copied. */
export interface XtraEntry {
    name: string;
    bytes: Buffer;
}
/** The name of the entry that holds the rating, as a percentage; see `percentOf`. */
export declare const SHARED_USER_RATING = "WM/SharedUserRating";
/** The name of the entry that holds the categories, Windows' keywords. */
export declare const CATEGORY = "WM/Category";
/** The entries of an Xtra box's `content`. Refuses content that doesn't add up. */
export declare function parseXtra(content: Buffer): XtraEntry[];
/** The text values of the entry named `name`, such as the categories. */
export declare function readStrings(entries: XtraEntry[], name: string): string[];
/** The first number of the entry named `name`, such as the rating's percentage. */
export declare function readNumber(entries: XtraEntry[], name: string): number | undefined;
/** `entries` with the entry named `name` holding the number `value`, or taken out with `null`. */
export declare function withNumber(entries: XtraEntry[], name: string, value: number | null): XtraEntry[];
/** `entries` with the entry named `name` holding `values`, or taken out if there are none. */
export declare function withStrings(entries: XtraEntry[], name: string, values: string[]): XtraEntry[];
/** The content of an Xtra box holding `entries`. */
export declare function encodeXtra(entries: XtraEntry[]): Buffer;
