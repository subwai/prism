import { writeRatingIntoFile } from '#disk/rating-file';
import type { SafeWriter } from '#disk/safe-write/safe-writer';
import { rateEntry } from '#edits/rating';
import type { PhotoLibrary } from '#library/library';
import { expect, test } from 'vitest';

const carryThumbnail = () => Promise.resolve();

test('only one to five stars, or none, rate an entry', async () => {
  const library = {} as PhotoLibrary;
  expect(() =>
    rateEntry({
      carryThumbnail,
      entryId: 'Trips',
      library,
      stars: 6 as never,
    }),
  ).toThrow(/one to five/u);
  await expect(rateEntry({ carryThumbnail, entryId: '.', library, stars: 3 })).rejects.toThrow(
    /open folder/u,
  );
});

test('a RAW photo is refused before anything is written', async () => {
  // The writer has no methods, so any use of it would fail with another message.
  const writer = {} as SafeWriter;
  await expect(writeRatingIntoFile({ file: '/a/IMG_1.CR3', stars: 3, writer })).rejects.toThrow(
    /never changes a camera’s RAW files/u,
  );
});
