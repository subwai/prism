import { changedAt, details, entry, openCatalog, type TestCatalog } from '#__tests__/fixtures';
import { entryNumberOf } from '#repositories/entries/entries';
import { entriesByNumber } from '#repositories/entries/photo-entries';
import { countHandedOverFiles } from '#repositories/handed-over-files';
import type { PhotoFile } from '#services/details/reusable-details';
import { countLeftToHandOver, readHandOverPage } from '#services/hand-over/export-pages';
import { handOverState } from '#services/hand-over/hand-over-state';
import {
  type HandOverPageToKeep,
  keepHandOverPage,
  pruneHandOvers,
} from '#services/hand-over/keep-pages';
import { DAY_MS } from '@prism/shared';
import { DETAILS_FORMAT_VERSION, MODIFIED_TIME_TOLERANCE_MS } from '@prism/sync';
import { expect, test } from 'vitest';

/** A photo or video listed with `inode`, as a read of its folder found it. */
function listed(id: string, inode: string, modifiedMs = 1000, size = 50) {
  const kind = id.endsWith('.mov') ? 'video' : 'image';
  return entry(id, { kind, metadata: { ...changedAt(modifiedMs, size), inode } });
}

/** The file at `id` as a read on the receiving side listed it. */
function asListed(id: string, overrides: Partial<PhotoFile> = {}): PhotoFile {
  return { file: `/host/${id}`, id, inode: '900', modifiedMs: 1000, size: 50, ...overrides };
}

function entryAt(catalog: TestCatalog, id: string) {
  const number = entryNumberOf(catalog.db, catalog.library, id);
  return number === undefined ? undefined : entriesByNumber(catalog.db, [number]).get(number);
}

function exifAt(catalog: TestCatalog, id: string) {
  return entryAt(catalog, id)?.exif;
}

/** Every page `sender` hands over, of `limit` files at most, from the start. */
function allPages(sender: TestCatalog, limit: number) {
  const pages = [];
  let resumeFrom = '';
  for (;;) {
    const page = readHandOverPage(sender.db, sender.library, { limit, resumeFrom });
    pages.push(page);
    if (page.isLast) {
      return pages;
    }
    ({ resumeFrom } = page);
  }
}

/** The first of `pages`, which every sender here has. */
function firstOf(pages: ReturnType<typeof allPages>) {
  const [first] = pages;
  if (!first) {
    throw new Error('A hand-over always has a page.');
  }
  return first;
}

/** `page` as a receiver keeps it, under hand-over `handOverId`. */
function toKeep(
  page: ReturnType<typeof readHandOverPage>,
  handOverId = 'mac-1',
): HandOverPageToKeep {
  return {
    detailsFormat: DETAILS_FORMAT_VERSION,
    files: page.files.map((file) => ({
      exif: file.exif,
      modifiedMs: file.modifiedMs,
      path: file.id,
      size: file.size,
      thumbnailKey: `key-of-${file.id}`,
    })),
    handOverId,
    isLast: page.isLast,
    resumeFrom: page.resumeFrom,
  };
}

/** A sender with two photos and a video read, one photo unread, and a folder. */
function senderWithDetails() {
  const sender = openCatalog('/share');
  sender.write([
    {
      entries: [
        entry('trip', { kind: 'directory' }),
        listed('trip/a.jpg', '11'),
        listed('trip/b.jpg', '12'),
        listed('trip/unread.jpg', '13'),
        listed('trip/clip.mov', '14'),
      ],
      kind: 'list',
    },
    {
      details: [
        details('trip/a.jpg', { camera: 'Canon', tags: ['beach'] }),
        details('trip/b.jpg', { camera: 'Nikon' }),
        details('trip/clip.mov', { rating: 4 }),
      ],
      kind: 'storeDetails',
    },
  ]);
  return sender;
}

test('a catalog hands over the photos and videos whose details it read, photos first', () => {
  const pages = allPages(senderWithDetails(), 1);
  const sent = pages.flatMap((page) => page.files.map((file) => [file.id, file.isVideo]));

  expect(sent).toEqual([
    ['trip/a.jpg', false],
    ['trip/b.jpg', false],
    ['trip/clip.mov', true],
  ]);
  expect(pages.at(-1)?.isLast).toBe(true);
  const sender = senderWithDetails();
  expect(countLeftToHandOver(sender.db, sender.library, '')).toBe(3);
  expect(countLeftToHandOver(sender.db, sender.library, firstOf(pages).resumeFrom)).toBe(2);
  expect(pages[0]?.files[0]).toMatchObject({ inode: '11', modifiedMs: 1000, size: 50 });
});

test('the receiver adopts the details of the same files, by path, size and time', () => {
  const receiver = openCatalog('/host');
  for (const page of allPages(senderWithDetails(), 2)) {
    expect(keepHandOverPage(receiver.db, receiver.library, toKeep(page), 0)).toEqual({
      kind: 'kept',
    });
  }
  // The host's own read lists the files with its own inodes, one a little later in time.
  receiver.write([
    {
      entries: [
        entry('trip', { kind: 'directory' }),
        listed('trip/a.jpg', '901', 1000 + MODIFIED_TIME_TOLERANCE_MS),
        listed('trip/b.jpg', '902', 1000, 51),
        listed('trip/clip.mov', '903'),
      ],
      kind: 'list',
    },
  ]);

  const written = receiver.write([
    {
      kind: 'adoptHandedOver',
      photos: [
        asListed('trip/a.jpg', { inode: '901', modifiedMs: 1000 + MODIFIED_TIME_TOLERANCE_MS }),
        asListed('trip/b.jpg', { inode: '902', size: 51 }),
        asListed('trip/clip.mov', { inode: '903' }),
      ],
    },
  ]);

  expect(written.adopted).toEqual([
    { id: 'trip/a.jpg', thumbnailKey: 'key-of-trip/a.jpg' },
    { id: 'trip/clip.mov', thumbnailKey: 'key-of-trip/clip.mov' },
  ]);
  expect(exifAt(receiver, 'trip/a.jpg')).toEqual({ camera: 'Canon', tags: ['beach'] });
  expect(entryAt(receiver, 'trip/clip.mov')?.rating).toBe(4);
  // A file whose size changed is read here; its handed-over row goes all the same.
  expect(exifAt(receiver, 'trip/b.jpg')).toBeUndefined();
  expect(countHandedOverFiles(receiver.db, receiver.library)).toBe(0);
});

test('a file whose time moved past the tolerance is read rather than adopted, leaving its thumbnail', () => {
  const receiver = openCatalog('/host');
  const page = firstOf(allPages(senderWithDetails(), 1));
  keepHandOverPage(receiver.db, receiver.library, toKeep(page), 0);
  const modifiedMs = 1000 + MODIFIED_TIME_TOLERANCE_MS + 1;
  receiver.write([{ entries: [listed('trip/a.jpg', '901', modifiedMs)], kind: 'list' }]);

  const written = receiver.write([
    { kind: 'adoptHandedOver', photos: [asListed('trip/a.jpg', { modifiedMs })] },
  ]);

  expect(written.adopted).toEqual([]);
  expect(written.leftThumbnails).toEqual(['key-of-trip/a.jpg']);
  expect(exifAt(receiver, 'trip/a.jpg')).toBeUndefined();
});

test('details in a format this build does not read are never kept', () => {
  const receiver = openCatalog('/host');
  const page = firstOf(allPages(senderWithDetails(), 10));
  const newer = { ...toKeep(page), detailsFormat: DETAILS_FORMAT_VERSION + 1 };

  expect(keepHandOverPage(receiver.db, receiver.library, newer, 0)).toEqual({
    kind: 'unreadable-format',
    readableFormats: [DETAILS_FORMAT_VERSION],
  });
  expect(countHandedOverFiles(receiver.db, receiver.library)).toBe(0);
  expect(handOverState(receiver.db, receiver.library).handOverId).toBeNull();
});

test('a hand-over cut off carries on from its last kept page, and another starts it over', () => {
  const receiver = openCatalog('/host');
  const pages = allPages(senderWithDetails(), 1);
  const first = firstOf(pages);
  keepHandOverPage(receiver.db, receiver.library, toKeep(first), 0);

  expect(handOverState(receiver.db, receiver.library)).toEqual({
    handOverId: 'mac-1',
    isFinished: false,
    resumeFrom: first.resumeFrom,
  });

  for (const page of pages.slice(1)) {
    keepHandOverPage(receiver.db, receiver.library, toKeep(page), 0);
  }
  expect(handOverState(receiver.db, receiver.library).isFinished).toBe(true);
  expect(countHandedOverFiles(receiver.db, receiver.library)).toBe(3);

  keepHandOverPage(receiver.db, receiver.library, toKeep(first, 'mac-2'), 0);
  expect(countHandedOverFiles(receiver.db, receiver.library)).toBe(1);
});

test('files a hand-over left waiting are dropped a month after its last page', () => {
  const receiver = openCatalog('/host');
  const page = firstOf(allPages(senderWithDetails(), 10));
  keepHandOverPage(receiver.db, receiver.library, toKeep(page), 0);

  pruneHandOvers(receiver.db, 29 * DAY_MS);
  expect(countHandedOverFiles(receiver.db, receiver.library)).toBe(2);
  pruneHandOvers(receiver.db, 31 * DAY_MS);
  expect(countHandedOverFiles(receiver.db, receiver.library)).toBe(0);
  expect(handOverState(receiver.db, receiver.library).handOverId).toBeNull();
});
