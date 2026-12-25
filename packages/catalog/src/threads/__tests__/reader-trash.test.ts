import { entry, openDatabase, spec } from '#__tests__/fixtures';
import { catalogDatabase } from '#database/catalog-database';
import { openRatingsToWrite } from '#database/ratings/open';
import { registerLibrary } from '#repositories/libraries';
import { viewSources } from '#services/views/catalog-views';
import { ViewOrders } from '#services/views/view-orders';
import { writeCatalog } from '#services/writes/write-catalog';
import { CatalogReader } from '#threads/reader';
import { defaultTrashChoices } from '@prism/shared';
import { expect, onTestFinished, test, vi } from 'vitest';

test("bulk Trash plans and file lists run on the views' thread, so the window is answered meanwhile", async () => {
  const connections = {
    index: openDatabase(),
    kind: 'shared' as const,
    ratings: openRatingsToWrite(':memory:'),
  };
  onTestFinished(() => connections.ratings.close());
  const library = registerLibrary(catalogDatabase(connections.index), '/library');
  const sources = viewSources(connections, '/library', library);
  const orders = new ViewOrders(sources);
  const held: (() => void)[] = [];
  let holding = false;
  const answer = <Value>(value: Value) =>
    holding
      ? new Promise<Value>((resolve) => {
          held.push(() => resolve(value));
        })
      : Promise.resolve(value);
  const reader = new CatalogReader(connections, '/library', library, () => null, {
    facets: (asked) => answer(orders.facets(asked)),
    make: (asked, generation) => answer(orders.make(asked, generation)),
    trashFiles: (folderId, matches, choices) =>
      answer(orders.trashFiles(folderId, matches, choices)),
    trashPlan: (folderId, matches, choices) => answer(orders.trashPlan(folderId, matches, choices)),
    unread: (asked) => Promise.resolve(orders.unread(asked)),
  });
  onTestFinished(() => reader.close());

  writeCatalog(sources.db, library, [{ entries: [entry('a.jpg'), entry('b.jpg')], kind: 'list' }]);
  const { version } = await reader.openView('view', spec({ recursive: true, search: 'a' }));

  holding = true;
  const planning = reader.viewTrashPlan('view', version, defaultTrashChoices());
  const listing = reader.viewTrashFiles('view', version, defaultTrashChoices());
  // Window reads keep answering immediately while Trash planning runs on the views' thread.
  expect(reader.viewRows('view', version, 0, 10)?.map((row) => row.id)).toEqual(['a.jpg']);
  expect(reader.entryAt('b.jpg')).toMatchObject({ id: 'b.jpg' });

  holding = false;
  for (const resolve of held.splice(0)) {
    resolve();
  }
  await vi.waitFor(() => expect(held).toEqual([]));

  expect((await planning)?.targets).toEqual(['a.jpg']);
  expect((await listing)?.trashed.map(({ entry: file }) => file.id)).toEqual(['a.jpg']);
  expect(await reader.viewTrashPlan('view', version + 1, defaultTrashChoices())).toBeNull();
  expect(await reader.viewTrashFiles('view', version + 1, defaultTrashChoices())).toBeNull();
});
