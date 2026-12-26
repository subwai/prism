import { HandOverIntake } from '#library/hand-over-intake';
import type { AdoptedPhoto, Catalog, PhotoFile, UnreadPhoto } from '@prism/catalog';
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
import { expect, onTestFinished, test, vi } from 'vitest';

const MAC_THUMBNAIL = Buffer.from('mac-thumbnail-bytes');
const noop = () => null;

const unread = (entry: number, id: string, size = 500): UnreadPhoto => ({
  entry,
  id,
  inode: String(40 + entry),
  modifiedMs: entry * 1000,
  size,
});

function fakeHostCatalog(initialUnread: UnreadPhoto[]) {
  const unreadById = new Map(initialUnread.map((photo) => [photo.id, photo]));
  const handedOver = new Map<
    string,
    { modifiedMs: number; size: number; thumbnailKey: string | null }
  >();
  let handOverId: string | null = null;
  const forgottenListeners: (() => void)[] = [];
  const folderListeners: ((changes: { folders: string[]; tiles: string[] }) => void)[] = [];

  const catalog = {
    activity: () => ({ busy: false, details: null, forgettingDetails: null, unsaved: 0 }),
    call(method: string, ...args: unknown[]) {
      if (method === 'handOverState') {
        return Promise.resolve({ handOverId, isFinished: false, resumeFrom: '' });
      }
      if (method === 'keepHandOverPage') {
        const { files, handOverId: nextId } = args[0] as {
          files: { modifiedMs: number; path: string; size: number; thumbnailKey: string | null }[];
          handOverId: string;
        };
        handOverId = nextId;
        for (const { modifiedMs, path: id, size, thumbnailKey } of files) {
          handedOver.set(id, { modifiedMs, size, thumbnailKey });
        }
      } else if (method === 'photosToRead') {
        return Promise.resolve([...unreadById.values()].slice(0, args[0] as number));
      } else if (method === 'adoptHandedOver') {
        const adopted: AdoptedPhoto[] = [];
        const leftThumbnails: string[] = [];
        for (const file of args[0] as PhotoFile[]) {
          const staged = handedOver.get(file.id);
          if (!staged) {
            continue;
          }
          handedOver.delete(file.id);
          if (staged.size === file.size && staged.modifiedMs === file.modifiedMs) {
            adopted.push({ id: file.id, thumbnailKey: staged.thumbnailKey });
            unreadById.delete(file.id);
          } else if (staged.thumbnailKey !== null) {
            leftThumbnails.push(staged.thumbnailKey);
          }
        }
        return Promise.resolve({ adopted, leftThumbnails });
      } else if (method === 'reuseDetails') {
        for (const { id } of args[0] as PhotoFile[]) {
          unreadById.delete(id);
        }
        // Pretend non-adopted photos reused details, avoiding disk/ExifTool in unit tests.
        return Promise.resolve([]);
      } else if (method === 'pruneHandOvers') {
        return Promise.resolve(handedOver.size);
      }
      return Promise.resolve();
    },
    close: () => Promise.resolve(),
    committed: () => Promise.resolve(),
    flush: () => null,
    onActivity: () => noop,
    onDetailsForgotten: (listener: () => void) => {
      forgottenListeners.push(listener);
      return noop;
    },
    onFoldersChanged: (listener: (changes: { folders: string[]; tiles: string[] }) => void) => {
      folderListeners.push(listener);
      return noop;
    },
    onWriteFailed: () => noop,
    write: () => 0,
  } as unknown as Catalog;

  return {
    addUnread: (photo: UnreadPhoto) => unreadById.set(photo.id, photo),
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
    remainingUnread: () => unreadById.size,
  };
}

test('HandOverIntake plugs into PhotoLibrary.details to adopt hand-overs, pack thumbnails, drop stale ones, and reclaim', async () => {
  const tempDir = await mkdtemp(path.join(tmpdir(), 'host-details-unit-'));
  const scratch = await realpath(tempDir);
  const waitingDir = path.join(scratch, 'hand-over-thumbnails');
  const packed = new Map<string, Uint8Array>();
  const packedStore = {
    has: (key: string) => packed.has(key),
    put: (key: string, bytes: Uint8Array) => {
      packed.set(key, bytes);
      return Promise.resolve();
    },
  } as unknown as PackedThumbnailStore;

  const adoptedPhoto = unread(1, 'adopted.jpg', 500);
  const fake = fakeHostCatalog([adoptedPhoto, unread(2, 'changed.jpg', 600)]);
  const onThumbnailPacked = vi.fn();
  const onDetailsWritten = vi.fn();
  const handOver = new HandOverIntake({
    catalog: fake.catalog,
    directory: waitingDir,
    onThumbnailPacked,
    packedStore,
  });
  let shareState: ShareState = 'online';
  const share = new Share(() => Promise.resolve({ state: shareState }));
  const library = PhotoLibrary.open(scratch, {
    connect: () => fake.catalog,
    detailsHandOver: handOver,
    onDetailsWritten,
    share,
  });
  onTestFinished(async () => {
    await handOver.close().catch(() => null);
    await library.close().catch(() => null);
    await rm(scratch, { force: true, recursive: true });
  });

  const adoptedKey = 'a'.repeat(64);
  const changedKey = 'b'.repeat(64);
  const bytes = MAC_THUMBNAIL.toString('base64');
  const details = JSON.stringify({ camera: 'Leica M11' });
  const page: HandOverPage = {
    detailsFormat: 1,
    files: [
      {
        details,
        modifiedTimeMs: 1000,
        path: 'adopted.jpg',
        sizeBytes: 500,
        thumbnail: { bytes, key: adoptedKey },
      },
      // Different size so adoptHandedOver reports its thumbnail as leftThumbnails.
      {
        details,
        modifiedTimeMs: 2000,
        path: 'changed.jpg',
        sizeBytes: 999,
        thumbnail: { bytes, key: changedKey },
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
  expect(onThumbnailPacked).toHaveBeenCalledTimes(1);
  // 1 for adopting adopted.jpg, 1 for reusing changed.jpg.
  expect(onDetailsWritten).toHaveBeenCalledTimes(2);

  const hostKey = entryThumbnailKey(adoptedPhoto);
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

  // PhotoLibrary automatically wakes library.details on folder changes, forgets, and share reconnect.
  const wakeTriggers: [UnreadPhoto, () => void | Promise<void>][] = [
    [unread(3, 'from-folder.jpg'), () => fake.emitFoldersChanged('.')],
    [unread(4, 'from-forget.jpg'), () => fake.emitDetailsForgotten()],
    [
      unread(5, 'from-online.jpg'),
      async () => {
        shareState = 'offline';
        await share.check();
        shareState = 'online';
        await share.check();
      },
    ],
  ];
  for (const [photo, wake] of wakeTriggers) {
    fake.addUnread(photo);
    await wake();
    await library.details.whenIdle();
    expect(fake.remainingUnread()).toBe(0);
  }
});
