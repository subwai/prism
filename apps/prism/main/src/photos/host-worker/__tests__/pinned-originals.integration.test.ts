import { makeTestEntry } from '#photos/host-worker/__tests__/loopback-wire';
import {
  entryNumberOf,
  media,
  originalBytes,
  pinnedLibrary,
  serveOriginals,
} from '#photos/host-worker/__tests__/pinned-library';
import { MINIMUM_FREE_BYTES } from '#photos/host-worker/pinned-originals/download-files';
import { readFile, stat, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { describe, expect, test } from 'vitest';

describe('pinned originals', () => {
  test('pinning a folder downloads its photos and videos, and unpinning deletes them', async () => {
    const { copies, host, pinned } = await pinnedLibrary({
      entries: [
        makeTestEntry('Trips', 'directory', '10'),
        media('Trips/beach.jpg', '11'),
        media('Trips/clip.mov', '12'),
        makeTestEntry('Trips/notes.txt', 'file', '13'),
        makeTestEntry('Work', 'directory', '20'),
        media('Work/desk.jpg', '21'),
      ],
    });
    serveOriginals(host, {});
    const nothing = { heldBytes: 0, heldFiles: 0, wantedBytes: 0, wantedFiles: 0 };
    expect(pinned.activity()).toEqual({ counts: nothing, folders: [], phase: 'idle', wait: null });

    await pinned.setFolderPinned('Trips', true);
    await pinned.whenIdle();

    const beach = path.join(copies, 'Trips', 'beach.jpg');
    const beachNumber = await entryNumberOf(host, 'Trips/beach.jpg');
    expect(await readFile(beach)).toEqual(originalBytes(beachNumber, 4096));
    expect((await stat(beach)).mtimeMs).toBe(2000);
    await expect(stat(path.join(copies, 'Trips', 'clip.mov'))).resolves.toBeTruthy();
    // Only photos and videos are kept, and only in the pinned folder.
    await expect(stat(path.join(copies, 'Trips', 'notes.txt'))).rejects.toThrow();
    await expect(stat(path.join(copies, 'Work'))).rejects.toThrow();
    expect(pinned.activity()).toEqual({
      counts: { heldBytes: 8192, heldFiles: 2, wantedBytes: 8192, wantedFiles: 2 },
      folders: ['Trips'],
      phase: 'idle',
      wait: null,
    });
    expect(await pinned.copies.copyOf('Trips/beach.jpg')).toEqual({
      file: beach,
      isCurrent: true,
      needsConversion: false,
    });
    expect(await pinned.copies.copyOf('Work/desk.jpg')).toBeNull();

    await pinned.setFolderPinned('Trips', false);
    await pinned.whenIdle();
    await expect(stat(path.join(copies, 'Trips'))).rejects.toThrow();
    expect(pinned.activity().counts).toEqual(nothing);
  });

  test('downloads wait while the host can’t read its library or the disk is nearly full', async () => {
    const entries = [makeTestEntry('Trips', 'directory', '10'), media('Trips/beach.jpg', '11')];
    const offline = await pinnedLibrary({ entries });
    // No originals set: the loopback host answers as one whose library is offline.
    await offline.pinned.setFolderPinned('Trips', true);
    await offline.pinned.whenIdle();
    expect(offline.pinned.activity()).toMatchObject({
      counts: { heldFiles: 0, wantedFiles: 1 },
      wait: { kind: 'host-offline' },
    });

    const full = await pinnedLibrary({ entries, freeBytes: MINIMUM_FREE_BYTES });
    serveOriginals(full.host, {});
    await full.pinned.setFolderPinned('Trips', true);
    await full.pinned.whenIdle();
    expect(full.pinned.activity().wait).toEqual({
      kind: 'disk-nearly-full',
      minimumFreeBytes: MINIMUM_FREE_BYTES,
    });
    expect(full.host.originalRequests).toEqual([]);
  });

  test('a file this Mac added and the host filed into a pinned folder becomes its copy', async () => {
    const { copies, host, pinned } = await pinnedLibrary({
      entries: [makeTestEntry('Trips', 'directory', '10'), media('Trips/added.jpg', '11')],
    });
    await pinned.setFolderPinned('Trips', true);
    await pinned.whenIdle();

    const added = path.join(path.dirname(copies), 'added-copy.jpg');
    await writeFile(added, Buffer.alloc(4096, 7));
    const add = { folderPath: 'Trips', localPath: added, name: 'added.jpg', opId: 'op-1' };
    expect(await pinned.keepAddedFile({ ...add, size: 10 })).toBe(false);
    expect(await pinned.keepAddedFile({ ...add, size: 4096 })).toBe(true);

    const kept = path.join(copies, 'Trips', 'added.jpg');
    expect(await readFile(kept)).toEqual(Buffer.alloc(4096, 7));
    expect(await pinned.copies.copyOf('Trips/added.jpg')).toEqual({
      file: kept,
      isCurrent: true,
      needsConversion: false,
    });
    await expect(stat(added)).rejects.toThrow();
    expect(host.originalRequests).toEqual([await entryNumberOf(host, 'Trips/added.jpg')]);
  });
});
