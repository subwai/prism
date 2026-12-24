import { type Replacement } from '#file-replacements';
import { type PhotoItems } from '#photos/heif/photo-items';
import type { WindowedFile } from '#windowed-file';
/** What gives the photo the XMP `packet`, in the place of any it has. */
export declare function xmpReplacements(file: WindowedFile, photo: PhotoItems, packet: string): Promise<Replacement[]>;
