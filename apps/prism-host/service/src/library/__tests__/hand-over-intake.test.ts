import { HandOverIntake } from '#library/hand-over-intake';
import type { AdoptedPhoto, Catalog, CatalogWrite, PhotoFile, UnreadPhoto } from '@prism/catalog';
import { PhotoLibrary, Share, type ShareState } from '@prism/library';
import {
  entryThumbnailKey,
  openPackedThumbnailStore,
  type PackedThumbnailStore,
} from '@prism/media';
import type { HandOverPage } from '@prism/sync';
import { existsSync } from 'node:fs';
import { mkdtemp, realpath, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { expect, onTestFinished, test } from 'vitest';

const MAC_THUMBNAIL = Buffer.from('mac-thumbnail-bytes');

function stopListening(): void {
  // No-op unsubscribe helper for the fake catalog.
}

/** Minimal in-memory `PackedThumbnailStore` for fast unit tests. */
function fakePackedStore(): {
  packed: Map<string, Uint8Array>;
  store: PackedThumbnailStore;
} {
  const packed = new Map<string, Uint8Array>();
  const store = {
    clear: () => {
      packed.clear();
      return Promise.resolve();
    },
    close: () => Promise.resolve(),
    delete: (key: string) => Promise.resolve(packed.delete(key)),
    get: (key: string) => Promise.resolve(packed.get(key) ?? null),
    has: (key: string) => packed.has(key),
    put: (key: string, bytes: Uint8Array) => {
      packed.set(key, bytes);
      return Promise.resolve();
    },
    stats: () => ({ count: packed.size, totalBytes: 0 }),
  } as unknown as PackedThumbnailStore;
  return { packed, store };
}

/** Fake `Catalog` that tracks handed-over rows, unread photos, and listener hooks. */
function fakeHostCatalog(initialUnread: UnreadPhoto[]) {
  const unread = [...initialUnread];
  const handedOver = new Map<
    string,
    { modifiedMs: number; size: number; thumbnailKey: string | null }
  >();
  let handOverId: string | null = null;
  const forgottenListeners: (() => void)[] = [];
  const folderListeners: ((changes: { folders: string[]; tiles: string[] }) => void)[] = [];
  const written: CatalogWrite[] = [];

  const catalog = {
    activity: () => ({
      busy: false,
      details: null,
      forgettingDetails: null,
      unsaved: 0,
    }),
    call(method: string, ...args: unknown[]) {
      switch (method) {
        case 'handOverState': {
          return Promise.resolve({ handOverId, isFinished: false, resumeFrom: '' });
        }
        case 'keepHandOverPage': {
          const { files, handOverId: nextId } = args[0] as {
            files: {
              modifiedMs: number;
              path: string;
              size: number;
              thumbnailKey: string | null;
            }[];
            handOverId: string;
          };
          handOverId = nextId;
          for (const file of files) {
            handedOver.set(file.path, {
              modifiedMs: file.modifiedMs,
              size: file.size,
              thumbnailKey: file.thumbnailKey,
            });
          }
          return Promise.resolve();
        }
        case 'photosToRead': {
          const limit = args[0] as number;
          return Promise.resolve(unread.slice(0, limit));
        }
        case 'adoptHandedOver': {
          const files = args[0] as PhotoFile[];
          const adopted: AdoptedPhoto[] = [];
          const leftThumbnails: string[] = [];
          for (const file of files) {
            const staged = handedOver.get(file.id);
            if (!staged) {
              continue;
            }
            handedOver.delete(file.id);
            if (staged.size === file.size && staged.modifiedMs === file.modifiedMs) {
              adopted.push({ id: file.id, thumbnailKey: staged.thumbnailKey });
              const index = unread.findIndex(({ id }) => id === file.id);
              if (index !== -1) {
                unread.splice(index, 1);
              }
            } else if (staged.thumbnailKey !== null) {
              leftThumbnails.push(staged.thumbnailKey);
            }
          }
          return Promise.resolve({ adopted, leftThumbnails });
        }
        case 'reuseDetails': {
          const files = args[0] as PhotoFile[];
          for (const file of files) {
            const index = unread.findIndex(({ id }) => id === file.id);
            if (index !== -1) {
              unread.splice(index, 1);
            }
          }
          // Pretend every non-adopted photo reused details, avoiding disk/ExifTool in unit tests.
          return Promise.resolve([]);
        }
        case 'pruneHandOvers': {
          return Promise.resolve(handedOver.size);
        }
        default: {
          return Promise.resolve();
        }
      }
    },
    close: () => Promise.resolve(),
    committed: () => Promise.resolve(),
    flush: () => null,
    onActivity: () => stopListening,
    onDetailsForgotten(listener: () => void) {
      forgottenListeners.push(listener);
      return stopListening;
    },
    onFoldersChanged(listener: (changes: { folders: string[]; tiles: string[] }) => void) {
      folderListeners.push(listener);
      return stopListening;
    },
    onWriteFailed: () => stopListening,
    write(write: CatalogWrite) {
      written.push(write);
      return written.length;
    },
  } as unknown as Catalog;

  return {
    addUnread(photo: UnreadPhoto) {
      unread.push(photo);
    },
    catalog,
    emitDetailsForgotten() {
      for (const listener of forgottenListeners) {
        listener();
      }
    },
    emitFoldersChanged(folderId: string) {
      for (const listener of folderListeners) {
        listener({ folders: [folderId], tiles: [] });
      }
    },
    remainingUnread: () => unread.length,
  };
}

test('HandOverIntake plugs into PhotoLibrary.details to adopt hand-overs, pack thumbnails, drop stale ones, and reclaim', async () => {
  const tempDir = await mkdtemp(path.join(tmpdir(), 'host-details-unit-'));
  const scratch = await realpath(tempDir);
  const waitingDir = path.join(scratch, 'hand-over-thumbnails');
  const { packed, store: packedStore } = fakePackedStore();
  const fake = fakeHostCatalog([
    { entry: 1, id: 'adopted.jpg', inode: '42', modifiedMs: 1000, size: 500 },
    { entry: 2, id: 'changed.jpg', inode: '43', modifiedMs: 2000, size: 600 },
  ]);

  let thumbnailsPacked = 0;
  let detailsWritten = 0;
  const handOver = new HandOverIntake({
    catalog: fake.catalog,
    directory: waitingDir,
    onThumbnailPacked: () => {
      thumbnailsPacked += 1;
    },
    packedStore,
  });
  let shareState: ShareState = 'online';
  const share = new Share(() => Promise.resolve({ state: shareState }));
  const library = PhotoLibrary.open(scratch, {
    connect: () => fake.catalog,
    detailsHandOver: handOver,
    onDetailsWritten: () => {
      detailsWritten += 1;
    },
    share,
  });

  onTestFinished(async () => {
    await handOver.close().catch(() => null);
    await library.close().catch(() => null);
    await rm(scratch, { force: true, recursive: true });
  });

  const adoptedKey = 'a'.repeat(64);
  const changedKey = 'b'.repeat(64);
  const page: HandOverPage = {
    detailsFormat: 1,
    files: [
      {
        details: JSON.stringify({ camera: 'Leica M11' }),
        modifiedTimeMs: 1000,
        path: 'adopted.jpg',
        sizeBytes: 500,
        thumbnail: { bytes: MAC_THUMBNAIL.toString('base64'), key: adoptedKey },
      },
      {
        details: JSON.stringify({ camera: 'Leica M11' }),
        modifiedTimeMs: 2000,
        path: 'changed.jpg',
        // Different size so adoptHandedOver reports its thumbnail as leftThumbnails.
        sizeBytes: 999,
        thumbnail: { bytes: MAC_THUMBNAIL.toString('base64'), key: changedKey },
      },
    ],
    handOverId: 'unit-hand-over-1',
    isLast: true,
    resumeFrom: '2',
  };
  await handOver.keepPage(page);

  library.details.start();
  await library.details.whenIdle();

  expect(fake.remainingUnread()).toBe(0);
  expect(thumbnailsPacked).toBe(1);
  // 1 for adopting adopted.jpg, 1 for reusing changed.jpg.
  expect(detailsWritten).toBe(2);

  const hostKey = entryThumbnailKey({
    id: 'adopted.jpg',
    inode: '42',
    modifiedMs: 1000,
    size: 500,
  });
  expect(hostKey).not.toBeNull();
  expect(Buffer.from(packed.get(hostKey as string) as Uint8Array)).toEqual(MAC_THUMBNAIL);

  // Waiting pack dropped both thumbnails, and reclaim() removes the empty waiting directory.
  await handOver.close();
  const waitingCheck = await openPackedThumbnailStore(waitingDir);
  try {
    expect(waitingCheck.has(adoptedKey)).toBe(false);
    expect(waitingCheck.has(changedKey)).toBe(false);
  } finally {
    await waitingCheck.close();
  }
  await handOver.reclaim();
  expect(existsSync(waitingDir)).toBe(false);

  // PhotoLibrary automatically wakes library.details on onFoldersChanged, onDetailsForgotten, and share reconnect.
  fake.addUnread({ entry: 3, id: 'from-folder.jpg', inode: '44', modifiedMs: 3000, size: 700 });
  fake.emitFoldersChanged('.');
  await library.details.whenIdle();
  expect(fake.remainingUnread()).toBe(0);

  fake.addUnread({ entry: 4, id: 'from-forget.jpg', inode: '45', modifiedMs: 4000, size: 800 });
  fake.emitDetailsForgotten();
  await library.details.whenIdle();
  expect(fake.remainingUnread()).toBe(0);

  shareState = 'offline';
  await share.check();
  fake.addUnread({ entry: 5, id: 'from-online.jpg', inode: '46', modifiedMs: 5000, size: 900 });
  shareState = 'online';
  await share.check();
  await library.details.whenIdle();
  expect(fake.remainingUnread()).toBe(0);
});
