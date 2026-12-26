import { treeListingOf } from '#data/__tests__/tree-listings';
import {
  EMPTY_TREE,
  type SubfolderGroup,
  subfoldersIn,
  type TreeState,
  withChangedTiles,
  withSubfolders,
  withWholeTree,
} from '#data/tree/tree-state';
import { expect, test, vi } from 'vitest';

/** Wraps `state.children`'s iterator so tests can count full Map clones (`new Map(children)`). */
function countChildrenClones(state: TreeState) {
  const children = new Map(state.children);
  const originalIterator = children[Symbol.iterator].bind(children);
  const iterate = vi.fn(() => originalIterator());
  children[Symbol.iterator] = iterate;
  return { iterate, state: { ...state, children } };
}

const initialTree = withWholeTree(
  EMPTY_TREE,
  treeListingOf([
    ['Album', '.', 'Album', null],
    ['Album/Kids', 'Album', 'Kids', null],
    ['Events', '.', 'Events', null],
    ['Events/Party', 'Events', 'Party', null],
    ['Trips', '.', 'Trips', null],
    ['Trips/Beach', 'Trips', 'Beach', null],
    ['Trips/Beach/Shore', 'Trips/Beach', 'Shore', null],
  ]),
);

function applySequentially<Item>(
  items: readonly Item[],
  apply: (state: TreeState, batch: readonly Item[]) => TreeState,
): TreeState {
  let state = initialTree;
  for (const item of items) {
    state = apply(state, [item]);
  }
  return state;
}

test('withSubfolders applies multiple groups identically to sequential updates with one Map clone', () => {
  const groups: SubfolderGroup[] = [
    {
      parentIds: ['Trips'],
      treeListing: treeListingOf([['Trips/Bay', 'Trips', 'Bay', null]], {
        root: [true, true, -1, false],
      }),
    },
    { parentIds: ['Album'], treeListing: treeListingOf([], { root: [true, true, -1, false] }) },
    {
      parentIds: ['Events'],
      treeListing: treeListingOf(
        [
          ['Events/Dinner', 'Events', 'Dinner', null],
          ['Events/Party', 'Events', 'Party', null],
        ],
        { root: [true, true, -1, true] },
      ),
    },
  ];

  const { iterate, state } = countChildrenClones(initialTree);
  const batched = withSubfolders(state, groups);
  const sequential = applySequentially(groups, withSubfolders);

  expect(iterate).toHaveBeenCalledTimes(1);
  expect([...batched.children.entries()]).toEqual([...sequential.children.entries()]);
  expect(batched.root).toEqual(sequential.root);
  expect(batched.children.has('Trips/Beach')).toBe(false);
  expect(batched.children.has('Album')).toBe(false);
  expect(subfoldersIn(batched, 'Trips').map((folder) => folder.id)).toEqual(['Trips/Bay']);
  expect(subfoldersIn(batched, 'Events').map((folder) => folder.id)).toEqual([
    'Events/Dinner',
    'Events/Party',
  ]);
  expect(batched.root).toMatchObject({ hasEntries: true, hasSubfolders: true, read: true });
});

test('withChangedTiles applies multiple listings with one Map clone and one sibling-array copy per parent', () => {
  const listings = [
    treeListingOf(
      [
        ['Album', '.', 'Album', [true, true, -1, false]],
        ['Events/Party', 'Events', 'Party', [true, false, -1, true]],
      ],
      { root: [true, false, -1, false] },
    ),
    treeListingOf(
      [
        ['Trips', '.', 'Trips', [true, true, -1, true]],
        ['Album', '.', 'Album', [true, true, -1, true]],
        ['Ghost', '.', 'Ghost', [true, false, -1, true]],
      ],
      { root: [true, true, -1, true] },
    ),
  ];

  const { iterate, state } = countChildrenClones(initialTree);
  const untouchedTripsChildren = state.children.get('Trips');
  const batched = withChangedTiles(state, listings);
  const sequential = applySequentially(listings, withChangedTiles);

  expect(iterate).toHaveBeenCalledTimes(1);
  expect([...batched.children.entries()]).toEqual([...sequential.children.entries()]);
  expect(batched.children.get('Trips')).toBe(untouchedTripsChildren);
  expect(batched.root).toEqual(sequential.root);
  expect(batched.root).toMatchObject({ hasEntries: true, hasSubfolders: true, read: true });
});

test('withSubfolders and withChangedTiles return the same state without cloning on empty batches', () => {
  const { iterate, state } = countChildrenClones(initialTree);
  expect(withSubfolders(state, [])).toBe(state);
  expect(withChangedTiles(state, [])).toBe(state);
  expect(iterate).not.toHaveBeenCalled();
});
