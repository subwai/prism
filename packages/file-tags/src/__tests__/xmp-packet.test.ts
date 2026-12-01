import {
  decodePacket,
  emptyPacket,
  encodePacket,
  encodePacketWithRoom,
  RATING,
  RATING_PERCENT,
  readSubjects,
  readValue,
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
