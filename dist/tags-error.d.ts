/**
 * A file whose tags can't be read or written safely: one laid out otherwise than its format
 * allows, or in a way this package doesn't write. Nothing in the file was changed.
 */
export declare class TagsError extends Error {
    name: string;
}
/** Throws a `TagsError` that says what is wrong with the file. */
export declare function refuse(reason: string): never;
