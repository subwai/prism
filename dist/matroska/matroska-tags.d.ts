import type { WindowedFile } from '#windowed-file';
/**
 * The values of the whole-file Tag's SimpleTags, by name. Several SimpleTags can have one name,
 * and their values are in the order the file gives them.
 */
export type MatroskaTags = Map<string, string[]>;
/** The values to give the whole-file Tag's SimpleTags, by name: one SimpleTag each, `[]` for none. */
export type MatroskaChanges = Record<string, string[]>;
/** The SimpleTags of the whole-file Tag of the Matroska file `file`, by name. */
export declare function readMatroskaTags(file: WindowedFile): Promise<MatroskaTags>;
/**
 * Makes `changes` to the SimpleTags of the whole-file Tag of the Matroska file `file`, moving
 * none of its Clusters.
 */
export declare function editMatroskaTags(file: WindowedFile, changes: MatroskaChanges): Promise<void>;
