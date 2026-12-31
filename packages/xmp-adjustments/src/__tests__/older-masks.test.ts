import {
  ADD,
  LINEAR,
  parseMaskGroups,
  RADIAL,
  writeCorrection,
  writeLinear,
  writeRadial,
  writeStroke,
} from '#__tests__/mask-xmp';
import type { MaskShape } from '#mask-types';
import { describe, expect, it } from 'vitest';

describe('mask groups from before Lightroom Classic 11', () => {
  it.each<{ name: string; list: string; masks: string; range?: string; expected: MaskShape[] }>([
    {
      expected: [
        { ...LINEAR, inverted: false, op: 'add' },
        {
          falloffHigh: 0.1,
          falloffLow: 0.1,
          inverted: false,
          kind: 'luminance-range',
          max: 0.8,
          min: 0.2,
          op: 'intersect',
        },
      ],
      list: 'GradientBasedCorrections',
      masks: writeLinear('crs:MaskValue="1.000000"'),
      name: 'a graduated filter narrowed by a luminance range',
      range:
        '<crs:CorrectionRangeMask crs:Version="+2" crs:Type="2" crs:LumMin="0.2" crs:LumMax="0.8" crs:LumFeather="0.5"/>',
    },
    {
      expected: [
        { ...RADIAL, inverted: true, op: 'add' },
        {
          dabs: [{ centerX: 0.7, centerY: 0.5, feather: 100, radius: 0.09 }],
          inverted: false,
          kind: 'brush',
          op: 'subtract',
        },
      ],
      list: 'CircularGradientBasedCorrections',
      masks:
        writeRadial('crs:MaskValue="1.000000" crs:Flipped="false"') +
        writeStroke('crs:MaskValue="0.000000"', ['r 0.09', 'M 0.7 0.5']),
      name: 'a radial filter on the outside of its ellipse, partly erased by a brush',
      range: '<crs:CorrectionRangeMask crs:Type="0" crs:LumMin="0" crs:LumMax="1"/>',
    },
    {
      expected: [
        {
          dabs: [{ centerX: 0.1, centerY: 0.2, density: 60, feather: 100, radius: 0.02 }],
          inverted: false,
          kind: 'brush',
          op: 'add',
        },
      ],
      list: 'PaintBasedCorrections',
      masks: writeStroke('crs:MaskValue="0.6"', ['d 0.1 0.2']),
      name: 'an adjustment brush at reduced density',
    },
  ])('parses $name', ({ expected, list, masks, range: wholeRange }) => {
    const groups = parseMaskGroups(writeCorrection(masks, { list, range: wholeRange }));
    expect(groups?.map((group) => group.shapes)).toEqual([expected]);
  });

  it('ignores the older lists when the modern one holds the same groups', () => {
    const groups = parseMaskGroups(
      writeCorrection(writeLinear(''), { list: 'GradientBasedCorrections' }) +
        writeCorrection(writeLinear(ADD)),
    );
    expect(groups).toHaveLength(1);
  });
});
