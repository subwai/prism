import { withSidecarRating } from '#edit/sidecar-rating';
import { parseXmpAdjustments } from '#parse/adjustments';
import { expect, test } from 'vitest';

/** A Lightroom sidecar with a crop, a tone edit, a mask and a keyword outside ASCII. */
function lightroomSidecar(attributes = '', children = ''): string {
  return `<x:xmpmeta xmlns:x="adobe:ns:meta/" x:xmptk="Adobe XMP Core 7.0-c000">
 <rdf:RDF xmlns:rdf="http://www.w3.org/1999/02/22-rdf-syntax-ns#">
  <rdf:Description rdf:about=""
    xmlns:xmp="http://ns.adobe.com/xap/1.0/"
    xmlns:dc="http://purl.org/dc/elements/1.1/"
    xmlns:crs="http://ns.adobe.com/camera-raw-settings/1.0/"
   xmp:CreatorTool="Lightroom"${attributes}
   crs:ProcessVersion="15.4"
   crs:Exposure2012="+1.25"
   crs:HasCrop="True"
   crs:CropTop="0.1" crs:CropLeft="0.1" crs:CropBottom="0.9" crs:CropRight="0.9">
   <!-- xmp:Rating="1" in a comment is no rating -->${children}
   <dc:subject><rdf:Bag><rdf:li>Skärgård</rdf:li></rdf:Bag></dc:subject>
   <crs:MaskGroupBasedCorrections><rdf:Seq><rdf:li>
     <rdf:Description crs:What="Correction" crs:CorrectionActive="true" crs:LocalExposure2012="0.5"/>
   </rdf:li></rdf:Seq></crs:MaskGroupBasedCorrections>
  </rdf:Description>
 </rdf:RDF>
</x:xmpmeta>`;
}

const rated = (sidecar: string, rating: 1 | 4 | 5 | null) =>
  withSidecarRating(Buffer.from(sidecar), rating).toString('utf8');

test.each([
  {
    after: lightroomSidecar('\n   xmp:Rating="4"'),
    before: lightroomSidecar('\n   xmp:Rating="2"'),
    name: 'an attribute',
  },
  {
    after: lightroomSidecar('', '\n   <xmp:Rating>4</xmp:Rating>'),
    before: lightroomSidecar('', '\n   <xmp:Rating>2</xmp:Rating>'),
    name: 'an element',
  },
])('changes and removes a rating written as $name, and no other character', ({ after, before }) => {
  expect(rated(before, 4)).toBe(after);
  expect(rated(before, null)).toBe(lightroomSidecar());
});

test('adds a rating, and leaves a sidecar that needs no change as it is', () => {
  const added = rated(lightroomSidecar(), 5);
  expect(added.replace(' xmp:Rating="5"', '')).toBe(lightroomSidecar());
  expect(rated(added, 5)).toBe(added);
  expect(rated(lightroomSidecar(), null)).toBe(lightroomSidecar());
  expect(parseXmpAdjustments(added).adjustments.metadata).toEqual({
    keywords: ['Skärgård'],
    rating: 5,
  });
});

test('binds a prefix of its own where the sidecar uses `xmp` for something else', () => {
  const sidecar = `<rdf:RDF xmlns:rdf="http://www.w3.org/1999/02/22-rdf-syntax-ns#">
    <rdf:Description xmlns:xmp="https://example.com/other/" xmp:Rating="2" />
  </rdf:RDF>`;
  expect(rated(sidecar, 4)).toBe(
    sidecar.replace('"2"', '"2" xmlns:xmp2="http://ns.adobe.com/xap/1.0/" xmp2:Rating="4"'),
  );
});

test('makes a new sidecar that holds only the rating', () => {
  const sidecar = withSidecarRating(null, 4).toString('utf8');
  expect(sidecar.startsWith('<?xpacket begin="\uFEFF"')).toBe(true);
  expect(parseXmpAdjustments(sidecar)).toEqual({
    adjustments: { hasSettings: false, metadata: { rating: 4 }, schemaVersion: 1 },
    adjustmentsHash: null,
  });
});

test.each([
  ['an empty file', ''],
  ['another format', 'not xml'],
  ['UTF-16', Buffer.from(lightroomSidecar(), 'utf16le').toString('latin1')],
  ['a rating cut short', lightroomSidecar('', '<xmp:Rating>2').split('</xmp')[0] ?? ''],
])('refuses %s', (_name, sidecar) => {
  expect(() => withSidecarRating(Buffer.from(sidecar, 'latin1'), 4)).toThrow(/XMP/u);
});
