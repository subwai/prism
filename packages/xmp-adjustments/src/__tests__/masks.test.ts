import {
  ADD,
  INTERSECT,
  LINEAR,
  parseMaskGroups,
  RADIAL,
  SUBTRACT,
  wrapCrs,
  writeCorrection,
  writeLinear,
  writeRadial,
  writeRange,
  writeStroke,
  writeSubject,
} from '#__tests__/mask-xmp';
import type { MaskShape } from '#mask-types';
import { parseXmpAdjustments } from '#parse/adjustments';
import { describe, expect, it } from 'vitest';

describe('mask groups', () => {
  it.each<{ name: string; masks: string; expected: MaskShape[] | undefined }>([
    {
      expected: [
        { ...LINEAR, inverted: false, op: 'add' },
        { ...RADIAL, inverted: false, op: 'subtract' },
        { ...RADIAL, inverted: false, op: 'intersect' },
        { ...RADIAL, inverted: true, op: 'add' },
      ],
      masks:
        writeLinear(ADD) +
        writeRadial(`${SUBTRACT} crs:Flipped="true"`) +
        writeRadial(`${INTERSECT} crs:Flipped="false"`) +
        writeRadial('crs:MaskBlendMode="0" crs:MaskInverted="true" crs:Flipped="false"'),
      name: 'linear and radial shapes add, subtract, intersect and invert',
    },
    {
      expected: [
        {
          dabs: [
            { centerX: 0.25, centerY: 0.5, feather: 100, radius: 0.02 },
            { centerX: 0.26, centerY: 0.5, feather: 30, flow: 80, radius: 0.018 },
            { centerX: 0.25, centerY: 0.5, density: 0, feather: 100, radius: 0.02 },
          ],
          inverted: false,
          kind: 'brush',
          op: 'add',
        },
      ],
      masks: `<rdf:li><rdf:Description crs:What="Mask/Aggregate" ${ADD}><crs:Masks><rdf:Seq>
        ${writeStroke(ADD, ['d 0.25 0.5', 'r 0.018', 'f 0.8', 'h 0.7', 'd 0.26 0.5', 'd 0.27'])}
        ${writeStroke('crs:MaskValue="0"', ['d 0.25 0.5'])}
      </rdf:Seq></crs:Masks></rdf:Description></rdf:li>`,
      name: 'a brush keeps its strokes in order, with an eraser stroke at density 0',
    },
    {
      expected: [
        {
          falloffHigh: 0.15,
          falloffLow: 0.1,
          inverted: false,
          kind: 'luminance-range',
          max: 0.35,
          min: 0.1,
          op: 'add',
        },
        {
          amount: 0.4,
          inverted: true,
          kind: 'color-range',
          op: 'add',
          samples: [
            [0.25, 0.03, 0.42],
            [0.5, 0.48, 0.55],
          ],
        },
      ],
      masks:
        writeRange(ADD, 'crs:Type="2" crs:Invert="false" crs:LumRange="0.0 0.1 0.35 0.5"') +
        writeRange(
          ADD,
          'crs:Type="1" crs:Invert="true" crs:ColorAmount="0.4"',
          `<crs:PointModels><rdf:Seq>
            <rdf:li>0.25 0.03 0.42 0.69 0.65 0</rdf:li><rdf:li>0.5 0.48 0.55 0.05 0.18 0</rdf:li>
          </rdf:Seq></crs:PointModels>`,
        ),
      name: 'luminance and color ranges',
    },
    {
      expected: [{ ...LINEAR, inverted: false, op: 'add' }],
      masks:
        writeRadial(`${ADD} crs:MaskActive="false"`) +
        writeRadial(INTERSECT) +
        writeLinear(ADD) +
        writeRadial(`${SUBTRACT} crs:MaskActive="false"`),
      name: 'masks that are switched off are left out, with what only cut from them',
    },
  ])('$name', ({ expected, masks }) => {
    const groups = parseMaskGroups(writeCorrection(masks));
    expect(groups).toEqual([
      {
        adjustments: { exposure: 1 },
        amount: 1,
        enabled: true,
        inverted: false,
        shapes: expected,
      },
    ]);
  });

  it.each<{ name: string; masks: string; expected: MaskShape[] | undefined }>([
    {
      expected: [{ ...LINEAR, inverted: false, op: 'add' }],
      masks: writeSubject(ADD) + writeRadial(SUBTRACT) + writeLinear(ADD),
      name: 'an added AI mask is left out, with what was cut from it',
    },
    {
      expected: undefined,
      masks: writeLinear(ADD) + writeSubject(INTERSECT),
      name: 'a group narrowed by an AI mask is dropped',
    },
    {
      expected: undefined,
      masks:
        writeLinear(ADD) + writeRange(INTERSECT, 'crs:Type="-1" crs:DepthRange="0 0.2 0.5 0.6"'),
      name: 'a group narrowed by a depth range is dropped',
    },
  ])('never covers more than Lightroom did: $name', ({ expected, masks }) => {
    const { adjustments } = parseXmpAdjustments(wrapCrs(writeCorrection(masks)));
    expect(adjustments.unsupported).toEqual(['ai-mask']);
    expect(adjustments.masks?.[0]?.shapes).toEqual(expected);
  });

  it('puts local sliders on the same scales as the global ones and omits those at zero', () => {
    const settings = `crs:CorrectionAmount="1.38" crs:LocalExposure2012="-0.0875" crs:LocalExposure="0.9"
      crs:LocalContrast2012="0.07" crs:LocalHighlights2012="-1" crs:LocalShadows2012="0.30326"
      crs:LocalWhites2012="0.1" crs:LocalBlacks2012="-0.2" crs:LocalTemperature="0.335862"
      crs:LocalTint="0" crs:LocalSaturation="-0.6" crs:LocalClarity2012="0.25"
      crs:LocalLuminanceNoise="0.4" crs:LocalSharpness="0.5"`;
    const [group] = parseMaskGroups(writeCorrection(writeLinear(ADD), { settings })) ?? [];
    expect(group?.amount).toBe(1.38);
    expect(group?.adjustments).toEqual({
      blacks: -20,
      clarity: 25,
      contrast: 7,
      exposure: -0.35,
      highlights: -100,
      luminanceNoise: 40,
      saturation: -60,
      shadows: 30.326,
      sharpness: 50,
      temperature: 33.5862,
      whites: 10,
    });
  });

  it.each([
    { name: 'switched off', settings: 'crs:CorrectionActive="false" crs:LocalTint="0.5"' },
    { name: 'without a moved slider', settings: 'crs:LocalTint="0" crs:LocalExposure2012="0"' },
    { name: 'at zero strength', settings: 'crs:CorrectionAmount="0" crs:LocalTint="0.5"' },
  ])('skips a group $name', ({ settings }) => {
    const correction = writeCorrection(writeLinear(ADD), { settings });
    const parsed = parseXmpAdjustments(wrapCrs(correction));
    expect(parsed.adjustments.masks).toBeUndefined();
    expect(parsed.adjustmentsHash).toBeNull();
  });
});
