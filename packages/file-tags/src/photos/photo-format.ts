import type { Replacement } from '#file-replacements';
import { refuse } from '#tags-error';
import type { WindowedFile } from '#windowed-file';
import { decodePacket } from '#xmp-encoding';

// What this package needs to know of each kind of photo to keep tags in it: where its XMP is, and
// what to replace for a new photo with other XMP. The tags themselves are the same in every kind.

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
export function xmpTextOf(bytes: Buffer): string {
  const text = decodePacket(bytes);
  if (text === null) {
    refuse('The photo’s XMP isn’t a packet.');
  }
  // Text that isn't valid UTF-8 would come back as other bytes.
  if (!Buffer.from(text).equals(bytes.subarray(0, Buffer.byteLength(text)))) {
    refuse('The photo’s XMP isn’t valid UTF-8.');
  }
  return text;
}
