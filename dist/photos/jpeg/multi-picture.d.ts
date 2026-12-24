import { type Replacement } from '#file-replacements';
import { type JpegLayout } from '#photos/jpeg/segments';
import type { WindowedFile } from '#windowed-file';
/** What keeps the list of the file's images right once `edits` are made. */
export declare function multiPictureEdits(file: WindowedFile, { segments, scanStart }: JpegLayout, edits: Replacement[]): Promise<Replacement[]>;
