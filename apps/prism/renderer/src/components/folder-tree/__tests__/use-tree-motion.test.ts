import type { TreeRow } from '#components/folder-tree/tree-rows';
import {
  MAX_ANIMATED_FOLDERS,
  slidesInRange,
  withOpeningFolders,
} from '#components/folder-tree/use-tree-motion';
import { expect, test, vi } from 'vitest';

function makeRows(count: number): TreeRow[] {
  const root: TreeRow = {
    depth: 0,
    entry: { id: '.', kind: 'directory', name: 'Pictures', parentId: '.' },
    parent: null,
    position: 1,
    siblings: 1,
  };
  return Array.from({ length: count }, (_value, index) =>
    index === 0
      ? root
      : {
          depth: 1,
          entry: { id: `F${index}`, kind: 'directory', name: `F${index}`, parentId: '.' },
          parent: root,
          position: index,
          siblings: count - 1,
        },
  );
}

test('slidesInRange inspects only the mounted range and computes slides for blocks inside it', () => {
  const rows = makeRows(10_000);
  const slidingIds = new Set(['F5002', 'F5003', 'F5004', 'F5010', 'F5011']);
  const predicate = vi.fn((row: TreeRow) => slidingIds.has(row.entry.id));

  const result = slidesInRange(rows, 5000, 5030, predicate, 32);

  // Never walks the full 10,000-row tree; only inspects the 30 mounted rows.
  expect(predicate).toHaveBeenCalledTimes(30);
  expect([...result.entries()]).toEqual([
    [5002, { depth: 0, height: 96, shift: 96 }],
    [5003, { depth: 32, height: 96, shift: 96 }],
    [5004, { depth: 64, height: 96, shift: 96 }],
    [5010, { depth: 0, height: 64, shift: 160 }],
    [5011, { depth: 32, height: 64, shift: 160 }],
  ]);
});

test('slidesInRange clamps bounds and handles empty ranges or blocks reaching the end', () => {
  const rows = makeRows(5);
  expect(slidesInRange(rows, 3, 3, () => true, 24).size).toBe(0);
  expect(slidesInRange(rows, 10, 20, () => true, 24).size).toBe(0);

  const tail = slidesInRange(
    rows,
    -5,
    100,
    (row) => row.entry.id === 'F3' || row.entry.id === 'F4',
    20,
  );
  expect([...tail.entries()]).toEqual([
    [3, { depth: 0, height: 40, shift: 40 }],
    [4, { depth: 20, height: 40, shift: 40 }],
  ]);
});

test('withOpeningFolders caps animated folders and returns null on bulk toggles', () => {
  const single = withOpeningFolders(new Set(), ['Trips']);
  expect(single).toEqual(new Set(['Trips']));

  const atLimit = Array.from({ length: MAX_ANIMATED_FOLDERS }, (_value, index) => `F${index}`);
  expect(withOpeningFolders(new Set(), atLimit)?.size).toBe(MAX_ANIMATED_FOLDERS);

  // Exceeding the limit in one call (e.g., Expand All on 44k folders) skips animation.
  const bulk = Array.from({ length: MAX_ANIMATED_FOLDERS + 1 }, (_value, index) => `F${index}`);
  expect(withOpeningFolders(new Set(), bulk)).toBeNull();

  // Exceeding the limit across multiple rapid toggles also skips animation.
  expect(withOpeningFolders(new Set(atLimit), ['Extra'])).toBeNull();
});
