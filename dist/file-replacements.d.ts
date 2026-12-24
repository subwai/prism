import type { PositionedFile } from '#windowed-file';
/** A run of bytes of a file, and what goes in its place in the new one. */
export interface Replacement {
    /** Where the run starts in the old file. */
    position: number;
    /** How many bytes of the old file it takes out, 0 to only insert. */
    length: number;
    /** What goes there instead, empty to only take bytes out. */
    bytes: Buffer;
}
/** Whether each of `replacements` is as long as what it replaces, so nothing in the file moves. */
export declare function keepsLength(replacements: Replacement[]): boolean;
/**
 * Where a run of bytes of the old file starts in the new one. It keeps its length and its bytes,
 * unless a replacement as long as what it takes out changes some of them, so whatever points at the
 * run can point at it there. Refuses a run that a longer or shorter replacement cuts into.
 */
export declare function movedPositionOf({ length, position }: Omit<Replacement, 'bytes'>, replacements: Replacement[]): number;
/** Writes `source`, which is `size` bytes long, to the empty file `target` with `replacements`. */
export declare function copyWithReplacements({ replacements, size, source, target, }: {
    replacements: Replacement[];
    size: number;
    source: PositionedFile;
    target: PositionedFile;
}): Promise<void>;
