import { HandOverPageSchema, MAX_HAND_OVER_PAGE } from '#protocol/hand-over';
import { DETAILS_FORMAT_VERSION } from '#protocol/versions';
import { safeParse } from 'valibot';
import { expect, test } from 'vitest';

const file = {
  details: '{"camera":"Canon"}',
  modifiedTimeMs: 1_700_000_000_123.5,
  path: 'Trips/Beach/IMG_1.jpg',
  sizeBytes: 2_200_000,
  thumbnail: { bytes: 'UklGRg==', key: 'a'.repeat(64) },
};

function page(files: unknown[]) {
  return {
    detailsFormat: DETAILS_FORMAT_VERSION,
    files,
    handOverId: 'share:1:epoch',
    isLast: false,
    resumeFrom: '1:42',
  };
}

test('a hand-over page carries each file with its details and, if kept, its thumbnail', () => {
  expect(
    safeParse(HandOverPageSchema, page([file, { ...file, thumbnail: undefined }])).success,
  ).toBe(true);
});

test('a page refuses a thumbnail key that is not one Prism makes, and pages past the limit', () => {
  const badKey = { ...file, thumbnail: { bytes: 'UklGRg==', key: '../../etc' } };
  expect(safeParse(HandOverPageSchema, page([badKey])).success).toBe(false);
  const tooMany = Array.from({ length: MAX_HAND_OVER_PAGE + 1 }, () => file);
  expect(safeParse(HandOverPageSchema, page(tooMany)).success).toBe(false);
});
