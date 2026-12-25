import { details, entry, filtered, openCatalog, openDatabase, spec } from '#__tests__/fixtures';
import { explainPlans } from '#__tests__/query-plans';
import { rateStored } from '#services/ratings/stored-ratings';
import { rowsOf } from '#services/trash/__tests__/trash-fixtures';
import { defaultTrashChoices } from '@prism/shared';
import { expect, test } from 'vitest';

test('a view’s plan matches as the view does, with ratings from both places', () => {
  const catalog = openCatalog();
  catalog.write([
    {
      entries: [
        entry('bad'),
        entry('bad/good.jpg'),
        entry('bad/clip.mov', { kind: 'video' }),
        entry('poor.jpg'),
        entry('fine.jpg'),
      ],
      kind: 'list',
    },
    {
      details: [
        details('bad/good.jpg', { rating: 5 }),
        details('poor.jpg', { rating: 2 }),
        details('fine.jpg', { rating: 4 }),
      ],
      kind: 'storeDetails',
    },
  ]);
  rateStored(catalog.stored, 'bad', 1);
  rateStored(catalog.stored, 'bad/clip.mov', 1);
  catalog.touch();
  const views = catalog.views();
  const { version } = views.openNow(
    'trash',
    spec({ recursive: true, ...filtered({ rating: ['max2'] }) }),
  );
  const result = views.trashPlan('trash', version, defaultTrashChoices());
  expect(result && rowsOf(result)).toEqual([
    ['.', ['bad trash', 'poor.jpg trash']],
    ['bad', ['bad/good.jpg keep']],
  ]);
  expect(result?.targets).toEqual(['bad/clip.mov', 'poor.jpg']);
  expect(views.trashPlan('trash', version + 1, defaultTrashChoices())).toBeNull();
});

test('a search matches folders by name, and filters that folders lack match none', () => {
  const catalog = openCatalog();
  catalog.write([
    {
      entries: [entry('tmp'), entry('tmp/a.jpg'), entry('tmp/b.jpg'), entry('c.jpg')],
      kind: 'list',
    },
    {
      details: [
        details('tmp/a.jpg', { rating: 5 }),
        details('c.jpg', { camera: 'X100V', tags: ['beach', 'sea'] }),
      ],
      kind: 'storeDetails',
    },
  ]);
  const views = catalog.views();
  const search = views.openNow('search', spec({ recursive: true, search: 'tmp' }));
  const searched = views.trashPlan('search', search.version, defaultTrashChoices());
  expect(searched && rowsOf(searched)).toEqual([
    ['.', ['tmp trash']],
    ['tmp', ['tmp/a.jpg keep']],
  ]);
  expect(searched?.targets).toEqual(['tmp/b.jpg']);
  const camera = views.openNow(
    'camera',
    spec({ recursive: true, ...filtered({ camera: ['X100V'] }) }),
  );
  const byCamera = views.trashPlan('camera', camera.version, defaultTrashChoices());
  expect(byCamera?.targets).toEqual(['c.jpg']);
  // Rows carry the details the sheet filters them by, as the gallery's search does.
  expect(byCamera?.groups[0]?.rows[0]?.entry.exif).toEqual({
    camera: 'X100V',
    tags: ['beach', 'sea'],
  });
});

test('tags are batch-loaded only for media entries shown in the plan or file list', () => {
  const database = openDatabase();
  const catalog = openCatalog('/library', database);
  catalog.write([
    {
      entries: [
        entry('bad'),
        entry('bad/good.jpg'),
        entry('bad/plain.jpg'),
        entry('tags-only.jpg'),
        entry('untagged.jpg'),
      ],
      kind: 'list',
    },
    {
      details: [
        details('bad/good.jpg', { camera: 'X100V', rating: 5, tags: ['keep'] }),
        details('bad/plain.jpg', { tags: ['inside'] }),
        details('tags-only.jpg', { rating: 1, tags: ['sunset'] }),
        details('untagged.jpg', { rating: 1 }),
      ],
      kind: 'storeDetails',
    },
  ]);
  rateStored(catalog.stored, 'bad', 1);
  catalog.touch();
  const views = catalog.views();

  // Matching only a folder with no conflict rows should not query `entry_tags` at all.
  const folderOnly = views.openNow('folder', spec({ recursive: true, search: 'bad' }));
  let planResult: ReturnType<typeof views.trashPlan> = null;
  const folderPlans = explainPlans(database, () => {
    planResult = views.trashPlan('folder', folderOnly.version, {
      ...defaultTrashChoices(),
      decisions: { bad: 'keep' },
    });
  });
  expect(planResult).not.toBeNull();
  expect(folderPlans.some((plan) => /entry_tags/u.test(plan))).toBe(false);

  // Plans attach tags to both tags-only and camera+tags rows without polluting untagged rows.
  const rated = views.openNow(
    'rated',
    spec({ recursive: true, ...filtered({ rating: ['max2'] }) }),
  );
  const trashPlan = views.trashPlan('rated', rated.version, defaultTrashChoices());
  const rows = trashPlan?.groups.flatMap((group) => group.rows) ?? [];
  expect(rows.find((row) => row.entry.id === 'bad/good.jpg')?.entry.exif).toEqual({
    camera: 'X100V',
    tags: ['keep'],
  });
  expect(rows.find((row) => row.entry.id === 'tags-only.jpg')?.entry.exif).toEqual({
    tags: ['sunset'],
  });
  expect(rows.find((row) => row.entry.id === 'untagged.jpg')?.entry.exif).toBeUndefined();

  // File lists also attach tags to both trashed and rescued files.
  const files = views.trashFiles('rated', rated.version, {
    ...defaultTrashChoices(),
    decisions: { 'bad/good.jpg': 'rescue' },
  });
  expect(files?.moved.find((file) => file.entry.id === 'bad/good.jpg')?.entry.exif).toEqual({
    camera: 'X100V',
    tags: ['keep'],
  });
  expect(files?.trashed.find((file) => file.entry.id === 'bad/plain.jpg')?.entry.exif).toEqual({
    tags: ['inside'],
  });
  expect(files?.trashed.find((file) => file.entry.id === 'tags-only.jpg')?.entry.exif).toEqual({
    tags: ['sunset'],
  });
});
