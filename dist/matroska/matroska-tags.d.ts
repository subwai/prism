import type { WindowedFile } from '#windowed-file';
/** The SimpleTags of the whole-file Tag, by name, to set to a value or to take out with `null`. */
export type MatroskaChanges = Record<string, string | null>;
/** The SimpleTags of the whole-file Tag of the Matroska file `file`, by name. */
export declare function readMatroskaTags(file: WindowedFile): Promise<Map<string, string>>;
/**
 * Makes `changes` to the SimpleTags of the whole-file Tag of the Matroska file `file`, moving
 * none of its Clusters.
 */
export declare function editMatroskaTags(file: WindowedFile, changes: MatroskaChanges): Promise<void>;
