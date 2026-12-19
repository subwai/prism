import { createPendingEdits } from '#data/edits/pending-edits';
import { folderAt, trailBelow, trailIn } from '#data/tree/trails';
import { EMPTY_TREE, type TreeState } from '#data/tree/tree-state';
import type { PhotoEntry, PhotoRoot } from '@prism/shared';
import { expect, test } from 'vitest';

const root: PhotoRoot = { id: '.', location: 'local', name: 'Pictures', session: 'test' };

function folder(id: string, parentId: string, read = true, hasSubfolders = true): PhotoEntry {
  const name = id.split('/').at(-1) ?? id;
  return {
    id,
    kind: 'directory',
    name,
    parentId,
    summary: { covers: [], hasEntries: true, hasSubfolders, read },
  };
}

/** A tree of `folders`, each under its parent, as the catalog's tree listing gives it. */
function treeOf(folders: PhotoEntry[]): TreeState {
  return { ...EMPTY_TREE, children: Map.groupBy(folders, (entry) => entry.parentId) };
}

const trips = folder('Trips', '.');
const rome = folder('Trips/Rome', 'Trips');
const day = folder('Trips/Rome/Day 1', 'Trips/Rome');

/** The edits after renaming Trips to Holidays. */
function renamedTrips() {
  const edits = createPendingEdits();
  edits
    .run(trips.id, 'name', 'Holidays', (edit) => {
      edits.renamed(trips.id, edit, { ...trips, id: 'Holidays', name: 'Holidays' });
      return Promise.resolve();
    })
    .catch(() => null);
  return edits.getSnapshot();
}

test("a trail goes from the root through the catalog's folders, or is null", () => {
  const known = { edits: createPendingEdits().getSnapshot(), tree: treeOf([trips, rome]) };
  expect(trailIn(root, known, rome.id)).toEqual([root, trips, rome]);
  expect(trailIn(root, known, root.id)).toEqual([root]);
  expect(trailIn(root, known, 'Trips/Gone')).toBeNull();
});

test('a folder inside one renamed here is found under its new name, by its old ID', () => {
  // The catalog moves what is inside a renamed folder with it, which the tree reads again.
  const holidays = folder('Holidays', '.');
  const tree = treeOf([
    holidays,
    folder('Holidays/Rome', 'Holidays'),
    folder('Holidays/Rome/Day 1', 'Holidays/Rome'),
  ]);
  const known = { edits: renamedTrips(), tree };
  expect(trailIn(root, known, day.id)?.map(({ id }) => id)).toEqual([
    '.',
    'Holidays',
    'Holidays/Rome',
    'Holidays/Rome/Day 1',
  ]);
  expect(folderAt(known.tree, 'Holidays/Rome')).toMatchObject({
    name: 'Rome',
    parentId: 'Holidays',
  });
  expect(folderAt(known.tree, rome.id)).toBeUndefined();
});

test('a folder being renamed shows its new name in trails at once, and its old one if it fails', async () => {
  const edits = createPendingEdits();
  const tree = treeOf([trips, rome]);
  const failing = Promise.withResolvers<null>();
  const renaming = edits.run(trips.id, 'name', 'Holidays', () => failing.promise);
  const names = () =>
    trailIn(root, { edits: edits.getSnapshot(), tree }, rome.id)?.map(({ name }) => name);
  expect(names()).toEqual(['Pictures', 'Holidays', 'Rome']);
  failing.reject(new Error('Not renamed.'));
  await expect(renaming).rejects.toThrow('Not renamed.');
  expect(names()).toEqual(['Pictures', 'Trips', 'Rome']);
});

test('a folder renamed here shows its new name in trails before the tree is read again', () => {
  // The tree still has the folder under its old ID.
  const known = { edits: renamedTrips(), tree: treeOf([trips, rome]) };
  expect(trailIn(root, known, rome.id)?.map(({ name }) => name)).toEqual([
    'Pictures',
    'Holidays',
    'Rome',
  ]);
});

test('the trail below an open folder is the way down to a folder inside it', () => {
  expect(trailBelow([root, trips], [root, trips, rome, day])).toEqual([rome, day]);
  expect(trailBelow([root], [root, trips])).toEqual([trips]);
  expect(trailBelow([root, trips], [root, trips])).toEqual([]);
  // Not inside it at all.
  expect(trailBelow([root, trips, rome], [root, trips])).toEqual([]);
  expect(trailBelow([root, folder('Other', '.')], [root, trips, rome])).toEqual([]);
});
