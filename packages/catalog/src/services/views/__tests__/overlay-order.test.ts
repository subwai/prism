import { openCatalog } from '#__tests__/fixtures';
import type { ScopeOrder } from '#repositories/entries/scope-orders';
import type { PendingAdd } from '#repositories/outbox/adds';
import { KIND_CODES } from '#repositories/queries/codes';
import { type ViewChanges, viewNumberOfAdd } from '#services/outbox/overlay';
import { overlayOrder } from '#services/views/overlay-order';
import { describe, expect, test } from 'vitest';

const ROOT_SCOPE = { directoryId: '.', recursive: false };

function emptyChanges(trashed: number[] = []): ViewChanges {
  return {
    ratings: new Map(),
    renamed: [],
    trashed,
  };
}

function pendingAdd(add: number, name: string, kind: number = KIND_CODES.image): PendingAdd {
  return {
    add,
    folder: null,
    folderKey: null,
    folderPath: '.',
    kind,
    modifiedMs: 1000,
    name,
    size: 100,
  };
}

describe('overlayOrder site-count concatenation with pending adds', () => {
  test('appends pending adds onto an empty base order', () => {
    const catalog = openCatalog();
    const base: ScopeOrder = {
      entries: new Int32Array(0),
      kinds: new Uint8Array(0),
      withoutValue: 0,
    };
    const adds = [
      pendingAdd(3, 'a.jpg', KIND_CODES.image),
      pendingAdd(7, 'b.mov', KIND_CODES.video),
    ];

    const result = overlayOrder(catalog.db, base, {
      adds,
      changes: emptyChanges(),
      scope: ROOT_SCOPE,
      sort: 'likes',
    });

    expect([...result.entries]).toEqual([viewNumberOfAdd(3), viewNumberOfAdd(7)]);
    expect([...result.kinds]).toEqual([KIND_CODES.image, KIND_CODES.video]);
    expect(result.withoutValue).toBe(2);
  });

  test('appends pending adds after kept entries and preserves existing withoutValue count', () => {
    const catalog = openCatalog();
    const base: ScopeOrder = {
      entries: new Int32Array([10, 20, 30]),
      kinds: new Uint8Array([KIND_CODES.directory, KIND_CODES.image, KIND_CODES.video]),
      withoutValue: 1,
    };
    const adds = [
      pendingAdd(1, 'new.jpg', KIND_CODES.image),
      pendingAdd(2, 'clip.mov', KIND_CODES.video),
    ];

    const result = overlayOrder(catalog.db, base, {
      adds,
      changes: emptyChanges([20]),
      scope: ROOT_SCOPE,
      sort: 'likes',
    });

    expect([...result.entries]).toEqual([10, 30, viewNumberOfAdd(1), viewNumberOfAdd(2)]);
    expect([...result.kinds]).toEqual([
      KIND_CODES.directory,
      KIND_CODES.video,
      KIND_CODES.image,
      KIND_CODES.video,
    ]);
    expect(result.withoutValue).toBe(3);
  });

  test('handles empty adds after trashing entries, including emptying the order', () => {
    const catalog = openCatalog();
    const base: ScopeOrder = {
      entries: new Int32Array([10, 20]),
      kinds: new Uint8Array([KIND_CODES.image, KIND_CODES.video]),
      withoutValue: 1,
    };

    const kept = overlayOrder(catalog.db, base, {
      adds: [],
      changes: emptyChanges([20]),
      scope: ROOT_SCOPE,
      sort: 'likes',
    });
    expect([...kept.entries]).toEqual([10]);
    expect([...kept.kinds]).toEqual([KIND_CODES.image]);
    expect(kept.withoutValue).toBe(0);

    const emptied = overlayOrder(catalog.db, base, {
      adds: [],
      changes: emptyChanges([10, 20]),
      scope: ROOT_SCOPE,
      sort: 'likes',
    });
    expect([...emptied.entries]).toEqual([]);
    expect([...emptied.kinds]).toEqual([]);
    expect(emptied.withoutValue).toBe(0);
  });
});
