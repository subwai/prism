import { openDatabase } from '#__tests__/fixtures';
import { catalogDatabase } from '#database/catalog-database';
import { changedEntryTagsSince, upsertSyncedEntryTag } from '#repositories/entry-tags';
import { expect, test } from 'vitest';

test('pages carry on inside one change number, and keep to the range of changes', () => {
  const db = catalogDatabase(openDatabase());
  const tooOld = { changeNumber: 1, entry: 9, tag: 'old' };
  const inRange = [
    { changeNumber: 2, entry: 1, tag: 'beach' },
    { changeNumber: 2, entry: 1, tag: 'sun' },
    { changeNumber: 2, entry: 2, tag: 'beach' },
    { changeNumber: 3, entry: 1, tag: 'art' },
  ];
  const tooNew = { changeNumber: 4, entry: 1, tag: 'new' };
  for (const row of [tooNew, ...inRange.toReversed(), tooOld]) {
    upsertSyncedEntryTag(db, 1, row);
  }

  const range = { limit: 2, sinceChangeNumber: 1, upToChangeNumber: 3 };
  const first = changedEntryTagsSince(db, 1, range);
  const second = changedEntryTagsSince(db, 1, { ...range, after: first.at(-1) });
  const third = changedEntryTagsSince(db, 1, { ...range, after: second.at(-1) });

  expect([first, second, third]).toEqual([inRange.slice(0, 2), inRange.slice(2), []]);
});
