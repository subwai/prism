import { parseXml } from '#xml/parse';
import {
  CRS_NAMESPACE,
  findRdfDescriptions,
  readPropertyElement,
  readPropertyText,
  readRdfContainerItems,
  unwrapRdfResource,
} from '#xml/rdf';
import { describe, expect, it } from 'vitest';

describe('xml and rdf parser', () => {
  it('parses embedded XMP packets with BOM, APP1 header, xpacket wrappers, and trailing padding', () => {
    const packet = [
      '\uFEFFhttp://ns.adobe.com/xap/1.0/\0',
      '<?xpacket begin="\uFEFF" id="W5M0MpCehiHzreSzNTczkc9d"?>',
      '<!-- exported metadata -->',
      '<x:xmpmeta xmlns:x="adobe:ns:meta/">',
      '  <rdf:RDF xmlns:rdf="http://www.w3.org/1999/02/22-rdf-syntax-ns#">',
      '    <rdf:Description rdf:about="" xmlns:crs="http://ns.adobe.com/camera-raw-settings/1.0/" crs:ProcessVersion="15.4" crs:Exposure2012="+0.75"/>',
      '  </rdf:RDF>',
      '</x:xmpmeta>',
      '<?xpacket end="w"?>',
      '   \0\0',
    ].join('\n');

    const descriptions = findRdfDescriptions(parseXml(packet));
    expect(descriptions).toHaveLength(1);
    expect(readPropertyText(descriptions, CRS_NAMESPACE, 'ProcessVersion')).toBe('15.4');
    expect(readPropertyText(descriptions, CRS_NAMESPACE, 'Exposure2012')).toBe('+0.75');
  });

  it('resolves any prefix bound to the CRS and RDF namespaces, plus element and attribute forms', () => {
    const xml = `
      <r:RDF xmlns:r="http://www.w3.org/1999/02/22-rdf-syntax-ns#">
        <r:Description xmlns:custom="http://ns.adobe.com/camera-raw-settings/1.0/" custom:Exposure2012="+1.25">
          <custom:Contrast2012>  +15 &amp; </custom:Contrast2012>
          <ToneCurvePV2012 xmlns="http://ns.adobe.com/camera-raw-settings/1.0/">
            <r:Seq>
              <r:li>0, 0</r:li>
              <r:li><![CDATA[128, 140]]></r:li>
              <r:li>255, 255</r:li>
            </r:Seq>
          </ToneCurvePV2012>
        </r:Description>
        <r:Description xmlns:cr="http://ns.adobe.com/camera-raw-settings/1.0/" cr:Vibrance="+20"/>
      </r:RDF>`;

    const descriptions = findRdfDescriptions(parseXml(xml));
    expect(descriptions).toHaveLength(2);
    expect(readPropertyText(descriptions, CRS_NAMESPACE, 'Exposure2012')).toBe('+1.25');
    expect(readPropertyText(descriptions, CRS_NAMESPACE, 'Contrast2012')).toBe('+15 &');
    expect(readPropertyText(descriptions, CRS_NAMESPACE, 'Vibrance')).toBe('+20');

    const curve = readPropertyElement(descriptions, CRS_NAMESPACE, 'ToneCurvePV2012');
    expect(readRdfContainerItems(curve).map((item) => item.text)).toEqual([
      '0, 0',
      '128, 140',
      '255, 255',
    ]);
  });

  it('unwraps both rdf:parseType="Resource" and nested rdf:Description list items', () => {
    const xml = `
      <rdf:RDF xmlns:rdf="http://www.w3.org/1999/02/22-rdf-syntax-ns#" xmlns:crs="http://ns.adobe.com/camera-raw-settings/1.0/">
        <rdf:Description>
          <crs:RetouchAreas>
            <rdf:Seq>
              <rdf:li rdf:parseType="Resource" crs:SpotType="heal"/>
              <rdf:li>
                <rdf:Description crs:SpotType="clone"/>
              </rdf:li>
            </rdf:Seq>
          </crs:RetouchAreas>
        </rdf:Description>
      </rdf:RDF>`;

    const descriptions = findRdfDescriptions(parseXml(xml));
    const items = readRdfContainerItems(
      readPropertyElement(descriptions, CRS_NAMESPACE, 'RetouchAreas'),
    );
    expect(
      items.map((item) => readPropertyText([unwrapRdfResource(item)], CRS_NAMESPACE, 'SpotType')),
    ).toEqual(['heal', 'clone']);
  });

  it.each([
    ['empty string', ''],
    ['plain text', 'not xml at all'],
    ['unclosed tag', '<rdf:RDF><rdf:Description crs:Exposure2012="1"'],
    ['unclosed comment', '<!-- never ends'],
    ['unclosed attribute quote', '<rdf:Description crs:Exposure2012="1.0/>'],
    ['mismatched closing tag', '<rdf:RDF><rdf:Description></wrong></rdf:RDF>'],
  ])('handles malformed input without throwing: %s', (_label, input) => {
    expect(() => findRdfDescriptions(parseXml(input))).not.toThrow();
  });
});
