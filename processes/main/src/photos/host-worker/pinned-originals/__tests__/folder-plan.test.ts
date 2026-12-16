import { copyPathOf } from '#photos/host-worker/pinned-originals/copies-folder';
import { type LocalItem, planFolder } from '#photos/host-worker/pinned-originals/folder-plan';
import type { NumberedCatalogEntry } from '@prism/catalog';
import path from 'node:path';
import { describe, expect, test } from 'vitest';

let nextEntry = 1;

const PLAIN_FILE = { modifiedMs: 2000, size: 100 };

function listed(
  id: string,
  kind: NumberedCatalogEntry['kind'],
  file: { size: number | null; modifiedMs: number | null } = PLAIN_FILE,
): NumberedCatalogEntry {
  nextEntry += 1;
  return { entry: nextEntry, id, inode: null, kind, ...file };
}

function copy(name: string, size = 100, mtimeMs = 2000): LocalItem {
  return { kind: 'file', mtimeMs, name, size };
}

describe('planning a pinned folder', () => {
  test('downloads the photos and videos it has no copy of, and counts what it holds', () => {
    const plan = planFolder(
      [
        listed('Trips/a.jpg', 'image'),
        listed('Trips/b.mov', 'video', { modifiedMs: 2000, size: 300 }),
        listed('Trips/notes.txt', 'file'),
        listed('Trips/Day 1', 'directory'),
      ],
      [copy('a.jpg')],
    );
    expect(plan.toDownload.map(({ id }) => id)).toEqual(['Trips/b.mov']);
    expect(plan.toDelete).toEqual([]);
    expect(plan.subfolders).toEqual(['Trips/Day 1']);
    expect(plan.counts).toEqual({ heldBytes: 100, heldFiles: 1, wantedBytes: 400, wantedFiles: 2 });
  });

  test('downloads a changed file again, keeping the older copy until the new one replaces it', () => {
    const plan = planFolder(
      [listed('a.jpg', 'image', { modifiedMs: 3000, size: 120 })],
      [copy('a.jpg', 100, 2000)],
    );
    expect(plan.toDownload.map(({ id }) => id)).toEqual(['a.jpg']);
    expect(plan.toDelete).toEqual([]);
    expect(plan.counts).toEqual({ heldBytes: 0, heldFiles: 0, wantedBytes: 120, wantedFiles: 1 });
  });

  test('counts a copy whose time differs by a rounding as up to date', () => {
    const plan = planFolder([listed('a.jpg', 'image')], [copy('a.jpg', 100, 2001.5)]);
    expect(plan.toDownload).toEqual([]);
  });

  test('deletes copies and folders the folder no longer holds, and left-over partial downloads', () => {
    const plan = planFolder(
      [listed('Trips', 'directory'), listed('kept.jpg', 'image'), listed('Album', 'image')],
      [
        copy('kept.jpg'),
        copy('gone.jpg'),
        copy('kept.jpg.0c5e.partial'),
        { kind: 'folder', mtimeMs: 0, name: 'Old Folder', size: 0 },
        { kind: 'folder', mtimeMs: 0, name: 'Trips', size: 0 },
        { kind: 'folder', mtimeMs: 0, name: 'Album', size: 0 },
      ],
    );
    expect(plan.toDelete.toSorted()).toEqual([
      'Album',
      'Old Folder',
      'gone.jpg',
      'kept.jpg.0c5e.partial',
    ]);
    expect(plan.toDownload.map(({ id }) => id)).toEqual(['Album']);
  });

  test('keeps no copy of names a Mac’s disk can’t tell apart, nor of files not read yet', () => {
    const plan = planFolder(
      [
        listed('IMG_1.JPG', 'image'),
        listed('img_1.jpg', 'image'),
        listed('Café.jpg'.normalize('NFC'), 'image'),
        listed('Café.jpg'.normalize('NFD'), 'image'),
        listed('unread.jpg', 'image', { modifiedMs: null, size: null }),
        listed('only.jpg', 'image'),
      ],
      [],
    );
    expect(plan.toDownload.map(({ id }) => id)).toEqual(['only.jpg']);
    expect(plan.counts.wantedFiles).toBe(1);
  });
});

describe('where a copy goes', () => {
  test('mirrors the library’s folders inside the folder of copies', () => {
    expect(copyPathOf('/copies', 'Trips/Beach/IMG_1.jpg')).toBe(
      path.join('/copies', 'Trips', 'Beach', 'IMG_1.jpg'),
    );
    expect(copyPathOf('/copies', '.')).toBe('/copies');
  });

  test('refuses an ID that would lead out of it', () => {
    expect(() => copyPathOf('/copies', '../outside.jpg')).toThrow();
    expect(() => copyPathOf('/copies', 'Trips//a.jpg')).toThrow();
  });
});
