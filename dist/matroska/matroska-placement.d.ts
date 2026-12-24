import { type Element } from '#matroska/ebml';
import { type MatroskaLayout } from '#matroska/matroska-layout';
import type { WindowedFile } from '#windowed-file';
/** A write of `bytes` at `position`. */
export interface Write {
    position: number;
    bytes: Buffer;
}
/** The writes that put Tags with data `tags` somewhere new, then void the old one, if any. */
export declare function writesForNewPlace(file: WindowedFile, layout: MatroskaLayout, tags: Buffer): Promise<Write[]>;
/** The writes that take Tags out: the SeekHead's entry first, then Tags itself. */
export declare function writesForRemoval(file: WindowedFile, layout: MatroskaLayout, tags: Element): Promise<Write[]>;
