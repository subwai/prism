import { openCatalog } from '#__tests__/fixtures';
import type { ScopeOrder } from '#repositories/entries/scope-orders';
import type { PendingAdd } from '#repositories/outbox/adds';
import { KIND_CODES } from '#repositories/queries/codes';
import { viewNumberOfAdd } from '#services/outbox/overlay';
import { overlayOrder } from '#services/views/overlay-order';
import { describe, expect, test } from 'vitest';

const { directory, image, video } = KIND_CODES;

const scopeOrderOf = (entries: number[], kinds: number[], withoutValue: number): ScopeOrder => ({
  entries: new Int32Array(entries),
  kinds: new Uint8Array(kinds),
  withoutValue,
});

const pendingAdd = (add: number, name: string, kind: number): PendingAdd => ({
  add,
  folder: null,
  folderKey: null,
  folderPath: '.',
  kind,
  modifiedMs: 1000,
  name,
  size: 100,
});

describe('overlayOrder site-count concatenation with pending adds', () => {
  test.each([
    {
      adds: [pendingAdd(3, 'a.jpg', image), pendingAdd(7, 'b.mov', video)],
      base: scopeOrderOf([], [], 0),
      expected: {
        entries: [viewNumberOfAdd(3), viewNumberOfAdd(7)],
        kinds: [image, video],
        withoutValue: 2,
      },
      label: 'appends pending adds onto an empty base order',
      trashed: [],
    },
    {
      adds: [pendingAdd(1, 'new.jpg', image), pendingAdd(2, 'clip.mov', video)],
      base: scopeOrderOf([10, 20, 30], [directory, image, video], 1),
      expected: {
        entries: [10, 30, viewNumberOfAdd(1), viewNumberOfAdd(2)],
        kinds: [directory, video, image, video],
        withoutValue: 3,
      },
      label: 'appends pending adds after kept entries and preserves existing withoutValue count',
      trashed: [20],
    },
    {
      adds: [],
      base: scopeOrderOf([10, 20], [image, video], 1),
      expected: { entries: [10], kinds: [image], withoutValue: 0 },
      label: 'drops trashed withoutValue entries when adds are empty',
      trashed: [20],
    },
    {
      adds: [],
      base: scopeOrderOf([10, 20], [image, video], 1),
      expected: { entries: [], kinds: [], withoutValue: 0 },
      label: 'empties the order when all entries are trashed and adds are empty',
      trashed: [10, 20],
    },
  ])('$label', ({ adds, base, expected, trashed }) => {
    const result = overlayOrder(openCatalog().db, base, {
      adds,
      changes: { ratings: new Map(), renamed: [], trashed },
      scope: { directoryId: '.', recursive: false },
      sort: 'likes',
    });

    expect([...result.entries]).toEqual(expected.entries);
    expect([...result.kinds]).toEqual(expected.kinds);
    expect(result.withoutValue).toBe(expected.withoutValue);
  });
});
