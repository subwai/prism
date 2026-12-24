import type { Replacement } from '#file-replacements';
import type { Item } from '#photos/heif/item-list';
import type { ItemLocation } from '#photos/heif/item-locations';
import { type PhotoItems } from '#photos/heif/photo-items';
import type { WindowedFile } from '#windowed-file';
/** A run of bytes of the file. */
export interface ByteRun {
    position: number;
    length: number;
}
/** Where in the file the content of the item at `location` is, less its empty runs. */
export declare function runsOf({ boxes }: PhotoItems, { extents, holder }: ItemLocation): ByteRun[];
/** Where in the file the content of `item` is. */
export declare function runsOfItem(photo: PhotoItems, { id }: Item): ByteRun[];
/** What puts `content` in the place of the content in `runs`, which is as long. */
export declare function replacementsOfContent(runs: ByteRun[], content: Buffer): Replacement[];
/** How many bytes `runs` take. */
export declare function lengthOf(runs: ByteRun[]): number;
/** Whether two runs have some of the same bytes. */
export declare function doRunsOverlap(one: ByteRun, other: ByteRun): boolean;
/** The content held in `runs`, one after another. */
export declare function readRuns(file: WindowedFile, runs: ByteRun[]): Promise<Buffer>;
