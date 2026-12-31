import { hasVisualAdjustments } from '#hash';
import { parseXmpAdjustments } from '#parse/adjustments';
import { expect, test } from 'vitest';

function xmpOf(attributes: string, children = ''): string {
  return `<rdf:RDF xmlns:rdf="http://www.w3.org/1999/02/22-rdf-syntax-ns#">
    <rdf:Description xmlns:crs="http://ns.adobe.com/camera-raw-settings/1.0/"
      xmlns:xap="http://ns.adobe.com/xap/1.0/" xmlns:dc="http://purl.org/dc/elements/1.1/"
      ${attributes}>${children}</rdf:Description></rdf:RDF>`;
}

const KEYWORDS = `<dc:subject><rdf:Bag>
  <rdf:li>Sea &amp; sky</rdf:li><rdf:li> Trips </rdf:li><rdf:li/><rdf:li>Trips</rdf:li>
</rdf:Bag></dc:subject>`;

test('reads the rating and keywords, which leave the hash as it was', () => {
  const edited = parseXmpAdjustments(xmpOf('crs:Exposure2012="+1.00"'));
  const tagged = parseXmpAdjustments(xmpOf('crs:Exposure2012="+1.00" xap:Rating="3"', KEYWORDS));
  expect(edited.adjustments.metadata).toBeUndefined();
  expect(tagged.adjustments.metadata).toEqual({ keywords: ['Sea & sky', 'Trips'], rating: 3 });
  expect(tagged.adjustmentsHash).toBe(edited.adjustmentsHash);

  const onlyTagged = parseXmpAdjustments(xmpOf('xap:Rating="3"', KEYWORDS));
  expect(onlyTagged.adjustmentsHash).toBeNull();
  expect(hasVisualAdjustments(onlyTagged.adjustments)).toBe(false);
});

test.each(['0', '-1', '6', 'x'])('takes a rating of %s for none', (rating) => {
  expect(parseXmpAdjustments(xmpOf(`xap:Rating="${rating}"`)).adjustments.metadata).toBeUndefined();
});
