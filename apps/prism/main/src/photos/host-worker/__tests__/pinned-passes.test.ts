import { makeTestEntry } from '#photos/host-worker/__tests__/loopback-wire';
import {
  entryNumberOf,
  media,
  pinnedLibrary,
  serveOriginals,
} from '#photos/host-worker/__tests__/pinned-library';
import { stat, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { describe, expect, test } from 'vitest';

describe('pinned passes', () => {
  test('after the host changes a photo, only the folders whose photos changed are read again', async () => {
    const { catchUp, copies, host, pinned } = await pinnedLibrary({
      entries: [
        makeTestEntry('Trips', 'directory', '10'),
        media('Trips/beach.jpg', '11'),
        makeTestEntry('Work', 'directory', '20'),
        media('Work/desk.jpg', '21'),
      ],
    });
    serveOriginals(host, {});
    await pinned.setFolderPinned('.', true);
    await pinned.whenIdle();
    expect(host.originalRequests).toHaveLength(2);

    // A stray file a full pass would delete, which a pass of the changed folder never sees.
    const stray = path.join(copies, 'Work', 'stray.partial');
    await writeFile(stray, 'left over');

    // A rating written into the photo on the host changes its size and time.
    const beachNumber = await entryNumberOf(host, 'Trips/beach.jpg');
    serveOriginals(host, { [beachNumber]: 5000 });
    host.catalog.write({
      entries: [media('Trips/beach.jpg', '11', { modifiedMs: 3000, size: 5000 })],
      kind: 'list',
    });
    await host.catalog.committed();
    await catchUp();

    expect(host.originalRequests.slice(2)).toEqual([beachNumber]);
    expect((await stat(path.join(copies, 'Trips', 'beach.jpg'))).size).toBe(5000);
    await expect(stat(stray)).resolves.toBeTruthy();
    expect(pinned.activity().counts).toEqual({
      heldBytes: 9096,
      heldFiles: 2,
      wantedBytes: 9096,
      wantedFiles: 2,
    });
  });

  test('a launch picks up the counts where the last pass left them, without reading every folder', async () => {
    const { copies, host, launch, pinned } = await pinnedLibrary({
      entries: [
        makeTestEntry('Trips', 'directory', '10'),
        media('Trips/beach.jpg', '11'),
        makeTestEntry('Work', 'directory', '20'),
        media('Work/desk.jpg', '21'),
      ],
    });
    serveOriginals(host, {});
    await pinned.setFolderPinned('.', true);
    await pinned.whenIdle();
    const counted = pinned.activity().counts;
    const stray = path.join(copies, 'Work', 'stray.partial');
    await writeFile(stray, 'left over');

    const relaunched = await launch();
    expect(relaunched.activity()).toMatchObject({ counts: counted, folders: ['.'] });
    await relaunched.whenIdle();
    await expect(stat(stray)).resolves.toBeTruthy();
    expect(host.originalRequests).toHaveLength(2);
    expect(relaunched.activity().counts).toEqual(counted);
  });

  test('a photo removed or moved on the host has its copy deleted, reading only the folders it left', async () => {
    const { catchUp, copies, host, pinned } = await pinnedLibrary({
      entries: [
        makeTestEntry('Trips', 'directory', '10'),
        media('Trips/beach.jpg', '11'),
        media('Trips/sea.jpg', '12'),
        makeTestEntry('Work', 'directory', '20'),
        media('Work/desk.jpg', '21'),
        makeTestEntry('Album', 'directory', '30'),
      ],
    });
    serveOriginals(host, {});
    await pinned.setFolderPinned('Trips', true);
    await pinned.setFolderPinned('Work', true);
    await pinned.whenIdle();
    const stray = path.join(copies, 'Work', 'stray.partial');
    await writeFile(stray, 'left over');

    host.catalog.write({ ids: ['Trips/beach.jpg'], kind: 'remove' });
    await host.catalog.call('move', 'Trips/sea.jpg', 'Album/sea.jpg');
    await host.catalog.committed();
    await catchUp();

    await expect(stat(path.join(copies, 'Trips', 'beach.jpg'))).rejects.toThrow();
    await expect(stat(path.join(copies, 'Trips', 'sea.jpg'))).rejects.toThrow();
    await expect(stat(path.join(copies, 'Album'))).rejects.toThrow();
    await expect(stat(stray)).resolves.toBeTruthy();
    expect(pinned.activity().counts).toEqual({
      heldBytes: 4096,
      heldFiles: 1,
      wantedBytes: 4096,
      wantedFiles: 1,
    });
  });

  test('a folder renamed on the host keeps its copies under its new name, counted once', async () => {
    const { catchUp, copies, host, pinned } = await pinnedLibrary({
      entries: [
        makeTestEntry('Trips', 'directory', '10'),
        makeTestEntry('Trips/Beach', 'directory', '11'),
        media('Trips/Beach/sand.jpg', '12'),
      ],
    });
    serveOriginals(host, {});
    await pinned.setFolderPinned('Trips', true);
    await pinned.whenIdle();

    await host.catalog.call('move', 'Trips/Beach', 'Trips/Shore');
    await host.catalog.committed();
    await catchUp();

    await expect(stat(path.join(copies, 'Trips', 'Beach'))).rejects.toThrow();
    await expect(stat(path.join(copies, 'Trips', 'Shore', 'sand.jpg'))).resolves.toBeTruthy();
    // Moved along with the folder, not downloaded again.
    expect(host.originalRequests).toHaveLength(1);
    expect(pinned.activity().counts).toEqual({
      heldBytes: 4096,
      heldFiles: 1,
      wantedBytes: 4096,
      wantedFiles: 1,
    });
  });
});
