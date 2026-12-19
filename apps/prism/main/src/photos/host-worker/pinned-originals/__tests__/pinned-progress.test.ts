import { testTempDirectory } from '#photos/host-worker/__tests__/loopback-wire';
import { PinnedProgress } from '#photos/host-worker/pinned-originals/pinned-progress';
import {
  type PassProgress,
  readSavedPins,
  writeSavedPins,
} from '#photos/host-worker/pinned-originals/saved-pins';
import { writeFile } from 'node:fs/promises';
import path from 'node:path';
import { describe, expect, test } from 'vitest';

const HALF_HELD = { heldBytes: 100, heldFiles: 1, wantedBytes: 200, wantedFiles: 2 };

const SAVED: PassProgress = {
  checkedChangeNumber: 40,
  counts: HALF_HELD,
  epoch: 'epoch-1',
  renamedFolders: [],
  seenChangeNumber: 42,
  unfinishedFolders: { 'Trips/Beach': HALF_HELD },
  vacatedFolders: ['Trips'],
};

function restored(saved: PassProgress = SAVED): PinnedProgress {
  const progress = new PinnedProgress();
  progress.restore(saved, { changeNumber: saved.seenChangeNumber, epoch: saved.epoch });
  return progress;
}

describe('pinned progress', () => {
  test('a launch picks up the saved progress only for the catalog it was saved for', () => {
    expect(restored().toSave()).toEqual(SAVED);
    expect(restored().checkedFor('epoch-1')).toBe(40);

    const newCatalog = new PinnedProgress();
    newCatalog.restore(SAVED, { changeNumber: 42, epoch: 'epoch-2' });
    expect(newCatalog.checkedFor('epoch-2')).toBeNull();

    // A catch-up that wasn't noted may have vacated folders the progress doesn't know about.
    const unnotedCatchUp = new PinnedProgress();
    unnotedCatchUp.restore(SAVED, { changeNumber: 43, epoch: 'epoch-1' });
    expect(unnotedCatchUp.checkedFor('epoch-1')).toBeNull();
  });

  test('a catch-up notes only the folders inside the pins, and says when one above a pin left', () => {
    const progress = restored();
    const update = { renamedFolders: [], vacatedFolders: ['Work', 'Trips/Beach'] };
    expect(progress.noteCatchUp(update, ['Trips/Beach'])).toBe(false);
    expect(progress.foldersToRevisit().toSorted()).toEqual(['Trips', 'Trips/Beach']);

    const above = { renamedFolders: [], vacatedFolders: ['Trips'] };
    expect(progress.noteCatchUp(above, ['Trips/Beach'])).toBe(true);
  });

  test('a renamed folder takes its downloads still to do along to its new name', () => {
    const progress = restored();
    progress.movedFolder({ from: 'Trips', to: 'Holidays' }, true);
    expect(progress.unfinishedFolders()).toEqual(['Holidays/Beach']);
    expect(progress.unfinishedCounts('Holidays/Beach')).toEqual(HALF_HELD);
    expect(progress.foldersToRevisit()).toContain('Holidays');
  });

  test('a folder is finished once its last download is in', () => {
    const progress = restored();
    progress.downloaded('Trips/Beach', 100);
    expect(progress.unfinishedFolders()).toEqual([]);
    expect(progress.counts).toEqual({ ...HALF_HELD, heldBytes: 200, heldFiles: 2 });
  });
});

describe('saved pins', () => {
  test('the saved pins and progress come back as written', async () => {
    const file = path.join(await testTempDirectory('prism-saved-pins-'), 'host.pinned.json');
    await writeSavedPins(file, { folders: ['Trips'], progress: SAVED });
    expect(await readSavedPins(file)).toEqual({ folders: ['Trips'], progress: SAVED });
  });

  test('a file of only the folders, as the first build saved, gives no progress', async () => {
    const file = path.join(await testTempDirectory('prism-saved-pins-'), 'host.pinned.json');
    await writeFile(file, JSON.stringify(['Trips', 'Work']));
    expect(await readSavedPins(file)).toEqual({ folders: ['Trips', 'Work'], progress: null });
  });

  test('a missing or unreadable file gives nothing pinned', async () => {
    const dir = await testTempDirectory('prism-saved-pins-');
    const broken = path.join(dir, 'broken.pinned.json');
    await writeFile(broken, '{ not json');
    expect(await readSavedPins(broken)).toEqual({ folders: [], progress: null });
    expect(await readSavedPins(path.join(dir, 'missing.json'))).toEqual({
      folders: [],
      progress: null,
    });
  });
});
