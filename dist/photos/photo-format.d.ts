import type { Replacement } from '#file-replacements';
import type { WindowedFile } from '#windowed-file';
/** What a new photo's metadata should be. */
export interface NewPhotoMetadata {
    /** Its whole XMP packet, or `null` if the photo has none and needs none. */
    packet: string | null;
    /**
     * The tags to take out of the first directory of its EXIF, if it has any: Windows keeps ratings
     * and keywords there too, and some apps would show those old ones before the new ones in XMP.
     */
    exifTagsToRemove: ReadonlySet<number>;
    /** Whether its keywords are replaced, so those kept outside XMP and EXIF, as IPTC, go too. */
    replacesKeywords: boolean;
}
/** One kind of photo. Both functions refuse, with a `TagsError`, one they don't understand. */
export interface PhotoFormat {
    /** The photo's XMP packet, or `null` if it has none. It reads as little of the photo as it can. */
    readXmp: (file: WindowedFile) => Promise<string | null>;
    /** What to replace in the photo for a new one with `metadata`. It writes nothing. */
    planNewPhoto: (file: WindowedFile, metadata: NewPhotoMetadata) => Promise<Replacement[]>;
}
/** The text of the XMP packet `bytes`, refused if it couldn't be written back as it was. */
export declare function xmpTextOf(bytes: Buffer): string;
