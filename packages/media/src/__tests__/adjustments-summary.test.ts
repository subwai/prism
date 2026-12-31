import { summarizeAdjustments } from '#adjustments-summary';
import type { PhotoAdjustments } from '@prism/xmp-adjustments';
import { expect, test } from 'vitest';

/** The summary of `settings`, stored as the catalog stores them. */
function summaryOf(settings: Partial<PhotoAdjustments>) {
  const adjustments = { hasSettings: true, schemaVersion: 1, ...settings };
  return summarizeAdjustments({
    adjustmentsHash: 'abc123',
    adjustmentsJson: JSON.stringify(adjustments),
  });
}

/** Each edit of `settings` as "name: value". */
function editsOf(settings: Partial<PhotoAdjustments>) {
  return summaryOf(settings)?.fields.map(({ name, value }) => `${name}: ${value}`);
}

test('lists the edits made, in words and in the order of Lightroom’s panels', () => {
  const mask = { adjustments: {}, amount: 1, enabled: true, inverted: false, shapes: [] };
  expect(
    editsOf({
      color: {
        colorGrading: { shadowHue: 200, shadowSat: 10 },
        hsl: { blue: { luminance: -5 }, red: { hue: 10 } },
        vibrance: 15,
      },
      crop: { angle: -1.5, bottom: 0.9, left: 0.1, right: 1, top: 0 },
      curves: { parametric: { lights: 10 }, red: [[0, 10]] },
      masks: [mask, mask],
      tone: { exposure: 0.5, highlights: -40 },
      vignette: { amount: -20 },
      whiteBalance: { kind: 'absolute', temperature: 5500, tint: 10 },
    }),
  ).toEqual([
    'Crop: Cropped',
    'Straighten: 1.5° counterclockwise',
    'White balance: 5,500 K, tint +10',
    'Exposure: +0.50',
    'Highlights: -40',
    'Tone curve: Sliders, red',
    'Vibrance: +15',
    'Color mixer: Blue, red',
    'Color grading: Adjusted',
    'Vignette: -20',
    'Masks: 2',
  ]);
  expect(
    editsOf({
      color: { convertToGrayscale: true, grayMixer: { red: 20 } },
      whiteBalance: { kind: 'relative', temperature: 0, tint: -5 },
    }),
  ).toEqual([
    'White balance: Temperature 0, tint -5',
    'Black & white: On',
    'Black & white mix: Red',
  ]);
});

test('names what Prism can’t show, even of a photo with no other edits', () => {
  expect(summaryOf({ unsupported: ['ai-mask', 'healing'] })).toEqual({
    fields: [],
    unsupported: ['AI masks', 'healing spots'],
  });
  // As a host with a newer version of Prism could send.
  expect(summaryOf({ unsupported: ['later-feature' as 'healing'] })).toBeNull();
});

test('has nothing to say of a photo without edits', () => {
  expect(summaryOf({})).toBeNull();
  expect(summarizeAdjustments({ adjustmentsHash: null, adjustmentsJson: null })).toBeNull();
  expect(summarizeAdjustments(null)).toBeNull();
});
