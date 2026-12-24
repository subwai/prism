import type { Replacement } from '#file-replacements';
import { type JpegLayout } from '#photos/jpeg/segments';
import type { WindowedFile } from '#windowed-file';
/** What takes the keywords out of the JPEG's IPTC. */
export declare function iptcKeywordEdits(file: WindowedFile, { segments }: JpegLayout): Promise<Replacement[]>;
