import { ADD, wrapCrs, writeCorrection, writeLinear, writeStroke } from '#__tests__/mask-xmp';
import { computeAdjustmentsHash } from '#hash';
import { parseXmpAdjustments } from '#parse/adjustments';
import type { ParsedAdjustments, PhotoAdjustments } from '#types';
import { describe, expect, it } from 'vitest';

/** Parses an older adjustment brush with a single dab command. */
function parseBrush(dab: string): ParsedAdjustments {
  const masks = writeStroke('crs:MaskValue="1"', [dab]);
  const xmp = wrapCrs(writeCorrection(masks, { list: 'PaintBasedCorrections' }));
  return parseXmpAdjustments(xmp);
}

describe('adjustmentsHash with masks', () => {
  it('stays the same through a JSON round trip and changes when a dab moves', () => {
    const { adjustments, adjustmentsHash } = parseBrush('d 0.1 0.2');

    expect(adjustments.hasSettings).toBe(true);
    expect(adjustmentsHash).toMatch(/^[\da-f]{32}$/u);
    const stored = JSON.stringify(adjustments);
    const restored = JSON.parse(stored) as PhotoAdjustments;
    expect(computeAdjustmentsHash(restored)).toBe(adjustmentsHash);
    expect(parseBrush('d 0.1 0.21').adjustmentsHash).not.toBe(adjustmentsHash);
  });

  it('is null when the only group is switched off', () => {
    const correction = writeCorrection(writeLinear(ADD));
    const { adjustments } = parseXmpAdjustments(wrapCrs(correction));
    const masks = adjustments.masks?.map((group) => ({ ...group, enabled: false }));
    expect(computeAdjustmentsHash({ ...adjustments, masks })).toBeNull();
  });
});
