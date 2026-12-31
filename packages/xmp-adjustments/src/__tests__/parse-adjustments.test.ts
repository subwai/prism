import { parseXmpAdjustments } from '#parse/adjustments';
import type { PhotoAdjustments } from '#types';
import { describe, expect, it } from 'vitest';

function wrapCrs(attributes: string, body = ''): string {
  return `<?xpacket begin="\uFEFF" id="W5M0MpCehiHzreSzNTczkc9d"?>
<x:xmpmeta xmlns:x="adobe:ns:meta/">
  <rdf:RDF xmlns:rdf="http://www.w3.org/1999/02/22-rdf-syntax-ns#">
    <rdf:Description rdf:about=""
      xmlns:crs="http://ns.adobe.com/camera-raw-settings/1.0/"
      ${attributes}>${body}</rdf:Description>
  </rdf:RDF>
</x:xmpmeta>
<?xpacket end="w"?>`;
}

describe('parseXmpAdjustments', () => {
  it('returns null hash and omits neutral Lightroom default settings', () => {
    const xmp = wrapCrs(
      `
      crs:ProcessVersion="15.4"
      crs:HasSettings="True"
      crs:HasCrop="False"
      crs:WhiteBalance="As Shot"
      crs:Temperature="5400"
      crs:Tint="+4"
      crs:Exposure2012="0.00"
      crs:Contrast2012="0"
      crs:Highlights2012="0"
      crs:Shadows2012="0"
      crs:Whites2012="0"
      crs:Blacks2012="0"
      crs:Vibrance="0"
      crs:Saturation="0"
      crs:ConvertToGrayscale="False"
      crs:ParametricShadows="0"
      crs:ParametricDarks="0"
      crs:ParametricLights="0"
      crs:ParametricHighlights="0"
      crs:ParametricShadowSplit="25"
      crs:ParametricMidtoneSplit="50"
      crs:ParametricHighlightSplit="75"
      crs:SplitToningShadowHue="210"
      crs:SplitToningShadowSaturation="0"
      crs:SplitToningBalance="0"
      crs:ColorGradeBlending="50"
      crs:PostCropVignetteAmount="0"
      crs:PostCropVignetteMidpoint="50"
      crs:PostCropVignetteFeather="50"
      `,
      `<crs:ToneCurvePV2012><rdf:Seq><rdf:li>0, 0</rdf:li><rdf:li>255, 255</rdf:li></rdf:Seq></crs:ToneCurvePV2012>`,
    );

    const parsed = parseXmpAdjustments(xmp);
    expect(parsed.adjustments).toEqual({
      hasSettings: true,
      processVersion: '15.4',
      schemaVersion: 1,
    });
    expect(parsed.adjustmentsHash).toBeNull();
  });

  it.each<{ name: string; attributes: string; expected: PhotoAdjustments['crop'] }>([
    {
      attributes:
        'crs:HasCrop="True" crs:CropTop="0.1" crs:CropLeft="0.05" crs:CropBottom="0.9" crs:CropRight="0.95" crs:CropAngle="-2.5"',
      expected: { angle: -2.5, bottom: 0.9, left: 0.05, right: 0.95, top: 0.1 },
      name: 'crop rectangle and straighten angle',
    },
    {
      attributes: 'crs:HasCrop="True" crs:CropAngle="1.25"',
      expected: { angle: 1.25, bottom: 1, left: 0, right: 1, top: 0 },
      name: 'straighten-only rotation with default bounds',
    },
    {
      attributes:
        'crs:HasCrop="True" crs:CropTop="0" crs:CropLeft="0" crs:CropBottom="1" crs:CropRight="1" crs:CropAngle="-0.0"',
      expected: undefined,
      name: 'identity crop is omitted',
    },
    {
      attributes: 'crs:HasCrop="False" crs:CropTop="0.2" crs:CropBottom="0.8"',
      expected: undefined,
      name: 'stale crop coordinates ignored when HasCrop is False',
    },
    {
      attributes: 'crs:HasCrop="True" crs:CropTop="0.8" crs:CropBottom="0.2"',
      expected: undefined,
      name: 'inverted bounds are ignored',
    },
    {
      attributes:
        'crs:HasCrop="True" crs:CropTop="0.1" crs:CropLeft="0.6" crs:CropBottom="0.9" crs:CropRight="0.4" crs:CropAngle="40"',
      expected: { angle: 40, bottom: 0.9, left: 0.6, right: 0.4, top: 0.1 },
      name: 'tall crop turned clockwise until left passes right',
    },
    {
      attributes:
        'crs:HasCrop="True" crs:CropTop="0.6" crs:CropLeft="0.1" crs:CropBottom="0.4" crs:CropRight="0.9" crs:CropAngle="-40"',
      expected: { angle: -40, bottom: 0.4, left: 0.1, right: 0.9, top: 0.6 },
      name: 'wide crop turned counterclockwise until top passes bottom',
    },
    {
      attributes:
        'crs:HasCrop="True" crs:CropTop="0.5" crs:CropLeft="0.6" crs:CropBottom="0.5" crs:CropRight="0.4" crs:CropAngle="40"',
      expected: undefined,
      name: 'turned crop without any area is ignored',
    },
  ])('crop: $name', ({ attributes, expected }) => {
    const parsed = parseXmpAdjustments(wrapCrs(attributes));
    expect(parsed.adjustments.crop).toEqual(expected);
    expect(parsed.adjustmentsHash === null).toBe(expected === undefined);
  });

  it.each<{ name: string; attributes: string; expected: PhotoAdjustments['whiteBalance'] }>([
    {
      attributes: 'crs:WhiteBalance="As Shot" crs:Temperature="5500" crs:Tint="+10"',
      expected: undefined,
      name: 'As Shot omits whiteBalance even when camera Kelvin is present',
    },
    {
      attributes: 'crs:WhiteBalance="Custom" crs:Temperature="6400" crs:Tint="+12"',
      expected: { kind: 'absolute', temperature: 6400, tint: 12 },
      name: 'Custom RAW Kelvin and tint',
    },
    {
      attributes: 'crs:WhiteBalance="Daylight"',
      expected: { kind: 'absolute', temperature: 5500, tint: 10 },
      name: 'named preset fallback when explicit Temperature is absent',
    },
    {
      attributes:
        'crs:WhiteBalance="Custom" crs:IncrementalTemperature="+18" crs:IncrementalTint="-6"',
      expected: { kind: 'relative', temperature: 18, tint: -6 },
      name: 'relative JPEG/TIFF white balance',
    },
    {
      attributes:
        'crs:WhiteBalance="Custom" crs:IncrementalTemperature="0" crs:IncrementalTint="0"',
      expected: undefined,
      name: 'zero relative white balance is omitted',
    },
  ])('white balance: $name', ({ attributes, expected }) => {
    expect(parseXmpAdjustments(wrapCrs(attributes)).adjustments.whiteBalance).toEqual(expected);
  });

  it.each<{ name: string; attributes: string; expected: PhotoAdjustments['tone'] }>([
    {
      attributes:
        'crs:ProcessVersion="15.4" crs:Exposure2012="+1.25" crs:Contrast2012="+20" crs:Highlights2012="-65" crs:Shadows2012="+40" crs:Whites2012="+15" crs:Blacks2012="-10"',
      expected: {
        blacks: -10,
        contrast: 20,
        exposure: 1.25,
        highlights: -65,
        shadows: 40,
        whites: 15,
      },
      name: 'PV2012+ sliders',
    },
    {
      attributes:
        'crs:ProcessVersion="11.0" crs:Exposure2012="+0.50" crs:Contrast="+25" crs:Shadows="5"',
      expected: { exposure: 0.5 },
      name: 'PV2012+ ignores stale legacy Contrast and Shadows tags',
    },
    {
      attributes:
        'crs:ProcessVersion="5.7" crs:Exposure="-0.50" crs:Contrast="+30" crs:Recovery="40" crs:FillLight="25" crs:Shadows="5"',
      expected: { contrast: 30, exposure: -0.5, highlights: -40, shadows: 25 },
      name: 'legacy PV5.7 maps Exposure, Contrast, Recovery, FillLight',
    },
  ])('tone: $name', ({ attributes, expected }) => {
    expect(parseXmpAdjustments(wrapCrs(attributes)).adjustments.tone).toEqual(expected);
  });

  it.each<{
    name: string;
    attributes: string;
    body?: string;
    expected: PhotoAdjustments['curves'];
  }>([
    {
      attributes:
        'crs:ParametricShadows="-10" crs:ParametricLights="+15" crs:ParametricShadowSplit="20" crs:ParametricMidtoneSplit="50" crs:ParametricHighlightSplit="80"',
      expected: {
        parametric: { highlightSplit: 80, lights: 15, shadowSplit: 20, shadows: -10 },
      },
      name: 'parametric curve with non-default splits',
    },
    {
      attributes:
        'crs:ParametricShadows="0" crs:ParametricDarks="0" crs:ParametricLights="0" crs:ParametricHighlights="0" crs:ParametricShadowSplit="15"',
      expected: undefined,
      name: 'parametric curve omitted when all four region sliders are zero',
    },
    {
      attributes: 'crs:ProcessVersion="15.4"',
      body: `
        <crs:ToneCurvePV2012><rdf:Seq><rdf:li>0, 8</rdf:li><rdf:li>128, 138</rdf:li><rdf:li>255, 250</rdf:li></rdf:Seq></crs:ToneCurvePV2012>
        <crs:ToneCurvePV2012Red><rdf:Seq><rdf:li>0, 0</rdf:li><rdf:li>128, 128</rdf:li><rdf:li>255, 255</rdf:li></rdf:Seq></crs:ToneCurvePV2012Red>
        <crs:ToneCurvePV2012Blue><rdf:Seq><rdf:li>0, 12</rdf:li><rdf:li>255, 255</rdf:li></rdf:Seq></crs:ToneCurvePV2012Blue>`,
      expected: {
        blue: [
          [0, 12],
          [255, 255],
        ],
        rgb: [
          [0, 8],
          [128, 138],
          [255, 250],
        ],
      },
      name: 'point curves keep non-identity RGB/Blue and omit identity Red',
    },
    {
      attributes: 'crs:ProcessVersion="15.4" crs:ToneCurveName2012="Medium Contrast"',
      expected: {
        rgb: [
          [0, 0],
          [32, 22],
          [64, 56],
          [128, 128],
          [192, 196],
          [255, 255],
        ],
      },
      name: 'named preset fallback when explicit ToneCurvePV2012 is absent',
    },
  ])('curves: $name', ({ attributes, body, expected }) => {
    expect(parseXmpAdjustments(wrapCrs(attributes, body)).adjustments.curves).toEqual(expected);
  });

  it('parses color, HSL, GrayMixer, color grading, and post-crop vignette', () => {
    const colorXmp = wrapCrs(`
      crs:Vibrance="+25" crs:Saturation="-10"
      crs:HueAdjustmentBlue="-15" crs:SaturationAdjustmentBlue="+20" crs:LuminanceAdjustmentOrange="+12"
      crs:GrayMixerRed="+40"
      crs:SplitToningShadowHue="220" crs:SplitToningShadowSaturation="18" crs:ColorGradeMidtoneLum="-5"
      crs:SplitToningHighlightHue="45" crs:SplitToningHighlightSaturation="0"
      crs:SplitToningBalance="+10" crs:ColorGradeBlending="70"
      crs:PostCropVignetteAmount="-35" crs:PostCropVignetteMidpoint="40"
      crs:PostCropVignetteRoundness="-20" crs:PostCropVignetteFeather="65"
      crs:PostCropVignetteHighlightContrast="15"
    `);

    const parsed = parseXmpAdjustments(colorXmp);
    expect(parsed.adjustments.color).toEqual({
      colorGrading: {
        balance: 10,
        blending: 70,
        midtoneLum: -5,
        shadowHue: 220,
        shadowSat: 18,
      },
      hsl: {
        blue: { hue: -15, saturation: 20 },
        orange: { luminance: 12 },
      },
      saturation: -10,
      vibrance: 25,
    });
    expect(parsed.adjustments.vignette).toEqual({
      amount: -35,
      feather: 65,
      highlights: 15,
      midpoint: 40,
      roundness: -20,
    });

    const bwXmp = wrapCrs(
      'crs:ConvertToGrayscale="True" crs:HueAdjustmentRed="+50" crs:GrayMixerRed="+30" crs:GrayMixerBlue="-45"',
    );
    expect(parseXmpAdjustments(bwXmp).adjustments.color).toEqual({
      convertToGrayscale: true,
      grayMixer: { blue: -45, red: 30 },
    });
  });

  it('produces identical output for attribute form and nested-element custom-prefix form', () => {
    const attributeForm = wrapCrs('crs:Exposure2012="+0.50" crs:Vibrance="+15"');
    const elementForm = `
      <rdf:RDF xmlns:rdf="http://www.w3.org/1999/02/22-rdf-syntax-ns#">
        <rdf:Description xmlns:cr="http://ns.adobe.com/camera-raw-settings/1.0/">
          <cr:Vibrance>15</cr:Vibrance>
          <cr:Exposure2012>0.5</cr:Exposure2012>
        </rdf:Description>
      </rdf:RDF>`;

    const first = parseXmpAdjustments(attributeForm);
    const second = parseXmpAdjustments(elementForm);
    expect(first).toEqual(second);
    expect(first.adjustmentsHash).toMatch(/^[\da-f]{32}$/u);
  });
});
