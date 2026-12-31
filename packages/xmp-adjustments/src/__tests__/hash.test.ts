import { computeAdjustmentsHash, hasVisualAdjustments } from '#hash';
import type { PhotoAdjustments } from '#types';
import { describe, expect, it } from 'vitest';

describe('computeAdjustmentsHash', () => {
  it.each<{ name: string; adjustments: PhotoAdjustments }>([
    {
      adjustments: { hasSettings: false, schemaVersion: 1 },
      name: 'empty adjustments',
    },
    {
      adjustments: {
        alreadyApplied: true,
        hasSettings: true,
        schemaVersion: 1,
        tone: { exposure: 1.5 },
      },
      name: 'alreadyApplied suppresses active tone edits',
    },
    {
      adjustments: {
        hasSettings: true,
        schemaVersion: 1,
        whiteBalance: { kind: 'as-shot' },
      },
      name: 'as-shot white balance',
    },
    {
      adjustments: {
        crop: { angle: -0, bottom: 1, left: 0, right: 1, top: 0 },
        hasSettings: true,
        schemaVersion: 1,
      },
      name: 'identity crop',
    },
    {
      adjustments: {
        curves: {
          rgb: [
            [0, 0],
            [255, 255],
          ],
        },
        hasSettings: true,
        schemaVersion: 1,
        unsupported: ['ai-mask', 'lens-profile'],
        vignette: { amount: 0, feather: 50, midpoint: 50 },
      },
      name: 'identity curve, zero vignette, and unsupported-only flags',
    },
  ])('returns null when no visual adjustments are active: $name', ({ adjustments }) => {
    expect(hasVisualAdjustments(adjustments)).toBe(false);
    expect(computeAdjustmentsHash(adjustments)).toBeNull();
  });

  it('is deterministic across key order, -0 normalization, and non-rendering metadata', () => {
    const first: PhotoAdjustments = {
      color: { saturation: -5, vibrance: 20 },
      hasSettings: true,
      processVersion: '11.0',
      schemaVersion: 1,
      tone: { contrast: 10, exposure: 0.5 },
      unsupported: ['lens-profile'],
    };

    const second = JSON.parse(
      '{"tone":{"exposure":0.5,"contrast":10},"color":{"vibrance":20,"saturation":-5},"hasSettings":false,"processVersion":"15.4","schemaVersion":1}',
    ) as PhotoAdjustments;
    if (second.tone !== undefined) {
      second.tone.highlights = -0;
    }

    const firstHash = computeAdjustmentsHash(first);
    const secondHash = computeAdjustmentsHash(second);
    expect(firstHash).toMatch(/^[\da-f]{32}$/u);
    expect(firstHash).toBe(secondHash);
    expect(hasVisualAdjustments(first)).toBe(true);
  });

  it('changes when any rendered visual parameter changes', () => {
    const base: PhotoAdjustments = {
      hasSettings: true,
      schemaVersion: 1,
      tone: { exposure: 0.5 },
    };
    const tweaked: PhotoAdjustments = {
      hasSettings: true,
      schemaVersion: 1,
      tone: { exposure: 0.51 },
    };

    expect(computeAdjustmentsHash(base)).not.toBe(computeAdjustmentsHash(tweaked));
  });
});
