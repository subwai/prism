import { entryThumbnailKey } from '#thumbnails/entry-thumbnail-key';
import { listedThumbnailKey, RENDER_PIPELINE_VERSION } from '#thumbnails/thumbnail-key';
import { expect, test } from 'vitest';

const LISTED = { file: 'Trips/a.jpg', inode: '42', modifiedMs: 1_700_000_000_000.5, size: 1000 };

// These are the hashes themselves, not worked out here: a change to an unedited photo's key would
// make every thumbnail of the library again.
const UNEDITED_KEY = '7bcdc2c0df74e54a4d6d02010675d368afb2c3f29443a92276c24dbf91cd843d';
const EDITED_KEY = '336705acc0f1340f0124b67f354ee5da9580ece3c7165a21ed0396c9e4cf8941';

test('a photo without edits keeps the thumbnail key it had before Prism knew of edits', () => {
  expect(listedThumbnailKey(LISTED, false)).toBe(UNEDITED_KEY);
  expect(listedThumbnailKey({ ...LISTED, adjustmentsHash: null }, false)).toBe(UNEDITED_KEY);
  expect(listedThumbnailKey({ ...LISTED, adjustmentsHash: undefined }, false)).toBe(UNEDITED_KEY);
});

test('edits name another thumbnail, the same one for a listed file and a catalog entry', () => {
  // The hash below holds this version, so both change together.
  expect(RENDER_PIPELINE_VERSION).toBe(4);
  expect(listedThumbnailKey({ ...LISTED, adjustmentsHash: 'abc123' }, false)).toBe(EDITED_KEY);
  const { file, ...state } = LISTED;
  expect(entryThumbnailKey({ ...state, adjustmentsHash: 'abc123', id: file })).toBe(EDITED_KEY);
});
