import { parseXmpAdjustments } from '#parse/adjustments';
import type { PhotoAdjustments } from '#types';
import { describe, expect, it } from 'vitest';

function wrapCrs(attributes: string, body = ''): string {
  return `<rdf:RDF xmlns:rdf="http://www.w3.org/1999/02/22-rdf-syntax-ns#">
  <rdf:Description xmlns:crs="http://ns.adobe.com/camera-raw-settings/1.0/" ${attributes}>${body}</rdf:Description>
</rdf:RDF>`;
}

describe('alreadyApplied guard and unsupported feature detection', () => {
  it('suppresses edits when crs:AlreadyApplied="True" unless overridden as a sidecar', () => {
    const exportedXmp = wrapCrs(`
      crs:ProcessVersion="15.4"
      crs:HasSettings="True"
      crs:AlreadyApplied="True"
      crs:Exposure2012="+1.50"
      crs:LensProfileEnable="1"
    `);

    const embedded = parseXmpAdjustments(exportedXmp);
    expect(embedded.adjustments).toEqual({
      alreadyApplied: true,
      hasSettings: true,
      processVersion: '15.4',
      schemaVersion: 1,
    });
    expect(embedded.adjustmentsHash).toBeNull();

    const sidecarOverride = parseXmpAdjustments(exportedXmp, { source: 'sidecar' });
    expect(sidecarOverride.adjustments.alreadyApplied).toBeUndefined();
    expect(sidecarOverride.adjustments.tone).toEqual({ exposure: 1.5 });
    expect(sidecarOverride.adjustments.unsupported).toEqual(['lens-profile']);
    expect(sidecarOverride.adjustmentsHash).toMatch(/^[\da-f]{32}$/u);
  });

  it.each<{
    name: string;
    attributes: string;
    body?: string;
    expected: PhotoAdjustments['unsupported'];
  }>([
    {
      attributes: 'crs:HasSettings="True"',
      body: `
        <crs:MaskGroupBasedCorrections>
          <rdf:Seq>
            <rdf:li rdf:parseType="Resource" crs:CorrectionActive="true">
              <crs:CorrectionMasks>
                <rdf:Seq>
                  <rdf:li rdf:parseType="Resource" crs:What="Mask/Image" crs:MaskActive="true" crs:MaskSubType="1"/>
                </rdf:Seq>
              </crs:CorrectionMasks>
            </rdf:li>
          </rdf:Seq>
        </crs:MaskGroupBasedCorrections>`,
      expected: ['ai-mask'],
      name: 'active AI mask (Mask/Image) flags ai-mask',
    },
    {
      attributes: 'crs:HasSettings="True"',
      body: `
        <crs:MaskGroupBasedCorrections>
          <rdf:Seq>
            <rdf:li rdf:parseType="Resource" crs:CorrectionActive="false">
              <crs:CorrectionMasks>
                <rdf:Seq>
                  <rdf:li rdf:parseType="Resource" crs:What="Mask/Image" crs:MaskActive="true"/>
                </rdf:Seq>
              </crs:CorrectionMasks>
            </rdf:li>
            <rdf:li rdf:parseType="Resource" crs:CorrectionActive="true">
              <crs:CorrectionMasks>
                <rdf:Seq>
                  <rdf:li rdf:parseType="Resource" crs:What="Mask/Gradient" crs:MaskActive="true"/>
                  <rdf:li rdf:parseType="Resource" crs:What="Mask/CircularGradient" crs:MaskActive="true"/>
                  <rdf:li rdf:parseType="Resource" crs:What="Mask/Paint" crs:MaskActive="true"/>
                  <rdf:li rdf:parseType="Resource" crs:What="Mask/RangeMask" crs:MaskActive="true"/>
                </rdf:Seq>
              </crs:CorrectionMasks>
            </rdf:li>
          </rdf:Seq>
        </crs:MaskGroupBasedCorrections>`,
      expected: undefined,
      name: 'disabled AI masks and geometric/range masks do not flag ai-mask',
    },
    {
      attributes:
        'crs:LensProfileEnable="1" crs:DenoiseAmount="50" crs:PerspectiveUpright="1" crs:LuminanceSmoothing="25"',
      body: `
        <crs:RetouchAreas>
          <rdf:Seq><rdf:li rdf:parseType="Resource" crs:SpotType="heal"/></rdf:Seq>
        </crs:RetouchAreas>
        <crs:RedEyeInfo>
          <rdf:Seq><rdf:li>0.5 0.5 0.02</rdf:li></rdf:Seq>
        </crs:RedEyeInfo>`,
      expected: ['denoise-ai', 'healing', 'lens-profile', 'red-eye', 'transform'],
      name: 'detects healing, red-eye, AI denoise, lens profile, and transform sorted alphabetically',
    },
    {
      attributes:
        'crs:LuminanceSmoothing="40" crs:ColorNoiseReduction="25" crs:LensProfileEnable="0" crs:PerspectiveScale="100"',
      expected: undefined,
      name: 'classic noise reduction and disabled lens/transform flags are not flagged',
    },
  ])('unsupported detection: $name', ({ attributes, body, expected }) => {
    const parsed = parseXmpAdjustments(wrapCrs(attributes, body));
    expect(parsed.adjustments.unsupported).toEqual(expected);
    // Unsupported-only edits do not activate rendering or produce an adjustmentsHash.
    expect(parsed.adjustmentsHash).toBeNull();
  });
});
