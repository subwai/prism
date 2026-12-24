import { type Replacement } from '#file-replacements';
import type { JpegLayout } from '#photos/jpeg/segments';
import type { WindowedFile } from '#windowed-file';
/**
 * What keeps the data after the image right once `edits` move it. Refuses a photo in which
 * something may point there in a way that isn't known.
 */
export declare function afterImageEdits(file: WindowedFile, layout: JpegLayout, edits: Replacement[]): Promise<Replacement[]>;
