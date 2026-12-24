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
