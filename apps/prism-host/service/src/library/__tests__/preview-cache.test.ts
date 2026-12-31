import { parsePreviewQueryParams, previewCacheKeyFor } from '#library/preview-cache';
import type { NumberedCatalogEntry } from '@prism/catalog';
import {
  DEFAULT_PREVIEW_DIMENSION_PX,
  MAX_PREVIEW_DIMENSION_PX,
  MIN_PREVIEW_DIMENSION_PX,
} from '@prism/sync';
import { expect, test } from 'vitest';

test('parses and clamps preview query parameters safely', () => {
  expect(parsePreviewQueryParams(new URLSearchParams())).toEqual({
    kind: 'ok',
    params: {
      format: 'webp',
      isFullSize: false,
      isUnedited: false,
      maxDimensionPx: DEFAULT_PREVIEW_DIMENSION_PX,
    },
  });
  expect(parsePreviewQueryParams(new URLSearchParams('full=1'))).toMatchObject({
    params: { isFullSize: true },
  });
  expect(parsePreviewQueryParams(new URLSearchParams('maxDimension=64&format=jpeg'))).toEqual({
    kind: 'ok',
    params: {
      format: 'jpeg',
      isFullSize: false,
      isUnedited: false,
      maxDimensionPx: MIN_PREVIEW_DIMENSION_PX,
    },
  });
  expect(parsePreviewQueryParams(new URLSearchParams('maxDimensionPx=99999'))).toEqual({
    kind: 'ok',
    params: {
      format: 'webp',
      isFullSize: false,
      isUnedited: false,
      maxDimensionPx: MAX_PREVIEW_DIMENSION_PX,
    },
  });
  expect(parsePreviewQueryParams(new URLSearchParams('format=bmp'))).toMatchObject({
    kind: 'invalid',
  });
  expect(parsePreviewQueryParams(new URLSearchParams('maxDimensionPx=-10'))).toMatchObject({
    kind: 'invalid',
  });
});

/** The key of the preview of a photo with these edits, asked for with `query`. */
function keyFor(query: string, adjustmentsHash: string | null) {
  const parsed = parsePreviewQueryParams(new URLSearchParams(query));
  if (parsed.kind !== 'ok') {
    throw new Error(parsed.message);
  }
  const entry: NumberedCatalogEntry = {
    adjustmentsHash,
    entry: 7,
    id: 'a.jpg',
    inode: '1',
    kind: 'image',
    modifiedMs: 1000,
    size: 10,
  };
  return previewCacheKeyFor(entry, parsed.params);
}

test('an edited photo asked for without its edits has the key of a photo nobody edited', () => {
  expect(keyFor('unedited=1', 'abc')).toBe(keyFor('', null));
  expect(keyFor('unedited=1', 'abc')).not.toBe(keyFor('', 'abc'));
  expect(keyFor('full=1&unedited=1', 'abc')).toBe(keyFor('full=1', null));
});
