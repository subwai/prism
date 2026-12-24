import { applyNotes, MEDIA, openPrimaryLibrary } from '#notes/__tests__/primary-library';
import {
  identityOf,
  makeNote,
  pairDevice,
  resultsOf,
  sendNotes,
} from '#notes/__tests__/test-notes';
import { readExif } from '@prism/media';
import { defaultTrashChoices } from '@prism/shared';
import { hashTrashPlan } from '@prism/sync';
import { readdir } from 'node:fs/promises';
import path from 'node:path';
import { describe, expect, it } from 'vitest';

const TRASH_DEFAULTS = defaultTrashChoices().defaults;

describe('the note applier (full disk, EXIF, catalog, and Trash)', () => {
  it('applies each kind of note, and answers with where the catalog holds it', async () => {
    const { hostDb, notes, root, runtime } = await openPrimaryLibrary({
      'Trips/beach.jpg': MEDIA.photo,
      'Trips/clip.mp4': MEDIA.clip,
      'Trips/old.jpg': MEDIA.photo,
      'Trips/rename-me.jpg': MEDIA.photo,
    });
    const laptop = pairDevice(hostDb, 'laptop');
    const old = await identityOf(root, 'Trips/old.jpg');
    const sent = sendNotes(hostDb, laptop, [
      makeNote(laptop, {
        file: await identityOf(root, 'Trips/beach.jpg'),
        kind: 'rate-file',
        rating: 4,
      }),
      makeNote(laptop, {
        folder: { fileIdHint: null, path: 'Trips' },
        kind: 'rate-folder',
        rating: 5,
      }),
      makeNote(laptop, {
        action: 'add',
        file: await identityOf(root, 'Trips/clip.mp4'),
        keyword: 'Beach',
        kind: 'change-keyword',
      }),
      makeNote(laptop, {
        file: await identityOf(root, 'Trips/rename-me.jpg'),
        kind: 'rename-file',
        newName: 'renamed.jpg',
      }),
      makeNote(laptop, {
        kind: 'trash',
        planHash: hashTrashPlan([old.path]),
        plannedEntries: [old],
        scope: {
          decisions: {},
          defaults: TRASH_DEFAULTS,
          depth: 'direct',
          filter: {},
          folderPath: 'Trips',
          search: 'old',
        },
      }),
    ]);
    expect(sent.map((receipt) => receipt.kind)).toEqual(['kept', 'kept', 'kept', 'kept', 'kept']);

    await applyNotes(notes);

    const results = resultsOf(hostDb, laptop);
    expect(results.map(({ outcome }) => outcome.kind)).toEqual([
      'applied',
      'applied',
      'applied',
      'applied',
      'applied',
    ]);
    const epoch = runtime.catalogEpoch;
    for (const { change } of results) {
      expect(change.epoch).toBe(epoch);
      expect(change.changeNumber).toBeGreaterThan(0);
    }
    expect((await readExif(path.join(root, 'Trips/beach.jpg'))).rating).toBe(4);
    expect(await runtime.library.listedEntry('Trips')).toMatchObject({ rating: 5 });
    expect((await readExif(path.join(root, 'Trips/clip.mp4'))).tags).toEqual(['Beach']);
    expect((await readdir(path.join(root, 'Trips'))).toSorted()).toEqual([
      'beach.jpg',
      'clip.mp4',
      'renamed.jpg',
    ]);
    expect(await runtime.library.listedEntry('Trips/renamed.jpg')).toMatchObject({
      id: 'Trips/renamed.jpg',
    });
    expect(await runtime.library.listedEntry('Trips/old.jpg')).toBeNull();
  });
});
