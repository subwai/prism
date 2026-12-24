import { decodePacket, encodePacket, encodePacketWithRoom } from '#xmp-encoding';
import {
  emptyPacket,
  RATING,
  RATING_PERCENT,
  readSubjects,
  readValue,
  withSubjects,
  withValue,
} from '#xmp-packet';
import { expect, test } from 'vitest';

/** A packet as Adobe writes one, with the rating as an attribute under another prefix. */
const ADOBE = `<?xpacket begin="﻿" id="W5M0MpCehiHzreSzNTczkc9d"?>
<x:xmpmeta xmlns:x="adobe:ns:meta/">
 <rdf:RDF xmlns:rdf="http://www.w3.org/1999/02/22-rdf-syntax-ns#">
  <rdf:Description rdf:about="" xmlns:ap="http://ns.adobe.com/xap/1.0/" ap:Rating="3"
    xmlns:MicrosoftPhoto="http://ns.microsoft.com/photo/1.0" MicrosoftPhoto:Rating="50">
   <dc:subject xmlns:dc="http://purl.org/dc/elements/1.1/">
    <rdf:Bag><rdf:li>beach</rdf:li><rdf:li>Tom &amp; Ann</rdf:li></rdf:Bag>
   </dc:subject>
  </rdf:Description>
 </rdf:RDF>
</x:xmpmeta>
${' '.repeat(100)}
<?xpacket end="w"?>`;

/** A packet as ExifTool writes one, with the rating as an element. */
const EXIFTOOL = `<x:xmpmeta xmlns:x='adobe:ns:meta/'>
<rdf:RDF xmlns:rdf='http://www.w3.org/1999/02/22-rdf-syntax-ns#'>
 <rdf:Description rdf:about=''
  xmlns:xmp='http://ns.adobe.com/xap/1.0/'>
  <xmp:Rating>4</xmp:Rating>
 </rdf:Description>
</rdf:RDF>
</x:xmpmeta>`;

test('a rating is read as an attribute or an element, under any prefix', () => {
  expect(readValue(ADOBE, RATING)).toBe('3');
  expect(readValue(EXIFTOOL, RATING)).toBe('4');
  expect(readValue(ADOBE, RATING_PERCENT)).toBe('50');
  expect(readValue(EXIFTOOL, RATING_PERCENT)).toBeUndefined();
});

test('a rating is changed where it is, and taken out with its percentage', () => {
  expect(readValue(withValue(ADOBE, RATING, 5), RATING)).toBe('5');
  expect(readValue(withValue(EXIFTOOL, RATING, 1), RATING)).toBe('1');
  const unrated = withValue(withValue(ADOBE, RATING, null), RATING_PERCENT, null);
  expect(readValue(unrated, RATING)).toBeUndefined();
  expect(readValue(unrated, RATING_PERCENT)).toBeUndefined();
  expect(readSubjects(unrated)).toEqual(['beach', 'Tom & Ann']);
  expect(readValue(withValue(EXIFTOOL, RATING, null), RATING)).toBeUndefined();
});

test('a rating is added to a packet without one, binding its prefix', () => {
  const rated = withValue(withValue(emptyPacket(), RATING, 2), RATING_PERCENT, 25);
  expect(readValue(rated, RATING)).toBe('2');
  expect(readValue(rated, RATING_PERCENT)).toBe('25');
  expect(decodePacket(Buffer.from(rated))).toBe(rated);
});

test('keywords come from dc:subject', () => {
  expect(readSubjects(ADOBE)).toEqual(['beach', 'Tom & Ann']);
  expect(readSubjects(EXIFTOOL)).toEqual([]);
});

test('a packet keeps its length by using up its whitespace, or says it doesn’t fit', () => {
  const length = Buffer.byteLength(ADOBE);
  const edited = encodePacket(withValue(ADOBE, RATING, 5), length);
  expect(edited?.length).toBe(length);
  expect(edited?.toString().endsWith('<?xpacket end="w"?>')).toBe(true);
  expect(encodePacket(ADOBE, 200)).toBeNull();
  expect(encodePacketWithRoom(EXIFTOOL).length).toBe(Buffer.byteLength(EXIFTOOL) + 1 + 2048);
});

test('bytes that aren’t an XMP packet are none', () => {
  expect(decodePacket(Buffer.from('nothing here'))).toBeNull();
  const padded = Buffer.concat([Buffer.from(EXIFTOOL), Buffer.alloc(8)]);
  expect(decodePacket(padded)).toBe(EXIFTOOL);
});

test('keywords replace the whole list, and the rest of the packet stays', () => {
  const edited = withSubjects(ADOBE, ['sea', 'a < b & c > d']);
  expect(readSubjects(edited)).toEqual(['sea', 'a < b & c > d']);
  expect(readValue(edited, RATING)).toBe('3');
  const without = withSubjects(edited, []);
  expect(readSubjects(without)).toEqual([]);
  // One element, however the old one was written.
  expect(edited.match(/<dc:subject/gu)).toHaveLength(1);
});

test('keywords are added to a packet whose description is empty, and in place of an empty list', () => {
  const added = withSubjects(emptyPacket(), ['one']);
  expect(readSubjects(added)).toEqual(['one']);
  const emptyList = ADOBE.replace(/<dc:subject[\s\S]*<\/dc:subject>/u, '<dc:subject />').replace(
    'rdf:about=""',
    'rdf:about="" xmlns:dc="http://purl.org/dc/elements/1.1/"',
  );
  const edited = withSubjects(emptyList, ['one']);
  expect(readSubjects(edited)).toEqual(['one']);
  expect(edited).not.toContain('<dc:subject />');
});
