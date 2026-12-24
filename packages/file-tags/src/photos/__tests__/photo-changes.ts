import { copyWithReplacements } from '#file-replacements';
import type { NewPhotoMetadata, PhotoFormat } from '#photos/photo-format';
import { WindowedFile } from '#windowed-file';
import { MemoryFile } from '../../__tests__/files.ts';

// What the tests of every kind of photo share: a photo in memory, read and written anew.

/** The XMP packet `format` finds in the photo `bytes`. */
export function xmpIn(format: PhotoFormat, bytes: Buffer): Promise<string | null> {
  return format.readXmp(new WindowedFile(new MemoryFile(bytes), bytes.length));
}

/** The new photo `format` makes of `bytes` with `metadata`, which only replaces the packet given. */
export async function newPhotoOf(
  format: PhotoFormat,
  bytes: Buffer,
  metadata: Partial<NewPhotoMetadata>,
): Promise<Buffer> {
  const source = new MemoryFile(bytes);
  const replacements = await format.planNewPhoto(new WindowedFile(source, bytes.length), {
    exifTagsToRemove: new Set(),
    packet: null,
    replacesKeywords: false,
    ...metadata,
  });
  const target = new MemoryFile(Buffer.alloc(0));
  await copyWithReplacements({ replacements, size: bytes.length, source, target });
  return target.bytes;
}

/** A small packet with `attributes` on its description, wrapped but with no room for edits. */
export function packetWith(attributes: string): string {
  return `<?xpacket begin='﻿' id='W5M0MpCehiHzreSzNTczkc9d'?>
<x:xmpmeta xmlns:x='adobe:ns:meta/'>
 <rdf:RDF xmlns:rdf='http://www.w3.org/1999/02/22-rdf-syntax-ns#'>
  <rdf:Description rdf:about='' xmlns:xmp='http://ns.adobe.com/xap/1.0/' ${attributes}/>
 </rdf:RDF>
</x:xmpmeta>
<?xpacket end='r'?>`;
}
