import { applyNotes, MEDIA, openPrimaryLibrary } from '#notes/__tests__/primary-library';
import {
  identityOf,
  makeNote,
  pairDevice,
  resultsOf,
  sendNotes,
} from '#notes/__tests__/test-notes';
import { makeBytes } from '#notes/uploads/__tests__/upload-temp';
import { readExif } from '@prism/media';
import { defaultTrashChoices, emptyFilter } from '@prism/shared';
import { hashTrashPlan } from '@prism/sync';
import { readdir, stat, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { describe, expect, it } from 'vitest';

const TRASH_DEFAULTS = defaultTrashChoices().defaults;

describe('the note applier', () => {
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

  it('files an add once its upload is in, and holds it until then', async () => {
    const { hostDb, notes, root, runtime } = await openPrimaryLibrary({
      'Trips/a.jpg': MEDIA.photo,
    });
    const phone = pairDevice(hostDb, 'phone');
    const bytes = makeBytes(50_000);
    const { hashOfBytes, streamOf } = await import('#notes/uploads/__tests__/upload-temp');
    const upload = { contentHash: hashOfBytes(bytes), sizeBytes: bytes.byteLength };
    sendNotes(hostDb, phone, [
      makeNote(phone, { ...upload, fileName: 'new.bin', folderPath: 'Trips', kind: 'add-file' }),
    ]);

    await applyNotes(notes);
    expect(notes.applier.waitOf('phone')).toMatchObject({ kind: 'waiting-for-upload' });
    expect(resultsOf(hostDb, phone)).toEqual([]);

    await runtime.primary?.uploads.staging.receive(upload, { body: streamOf(bytes), offset: 0 });
    await applyNotes(notes);

    const [result] = resultsOf(hostDb, phone);
    expect(result?.outcome).toMatchObject({ kind: 'filed', path: 'Trips/new.bin' });
    expect((await stat(path.join(root, 'Trips/new.bin'))).size).toBe(bytes.byteLength);
    expect(notes.applier.waitOf('phone')).toEqual({ kind: 'nothing-waiting' });
  });

  it('merges two devices’ ratings of one photo by clock, whatever order they arrive in', async () => {
    const { hostDb, notes, root } = await openPrimaryLibrary({ 'beach.jpg': MEDIA.photo });
    const laptop = pairDevice(hostDb, 'laptop');
    const desktop = pairDevice(hostDb, 'desktop');
    const saw = await identityOf(root, 'beach.jpg');
    const now = Date.now();

    // The desktop rated it later, but its note arrives first.
    sendNotes(hostDb, desktop, [
      makeNote(
        desktop,
        { file: saw, kind: 'rate-file', rating: 2 },
        { counter: 0, wallTimeMs: now },
      ),
    ]);
    await applyNotes(notes);
    sendNotes(hostDb, laptop, [
      makeNote(
        laptop,
        { file: saw, kind: 'rate-file', rating: 5 },
        { counter: 0, wallTimeMs: now - 60_000 },
      ),
    ]);
    await applyNotes(notes);

    expect(resultsOf(hostDb, desktop)[0]?.outcome).toEqual({ kind: 'applied' });
    expect(resultsOf(hostDb, laptop)[0]?.outcome).toEqual({
      kind: 'superseded',
      laterDeviceId: 'desktop',
    });
    expect((await readExif(path.join(root, 'beach.jpg'))).rating).toBe(2);
  });

  it('sets aside a note about a file changed outside Prism, or gone', async () => {
    const { hostDb, notes, root } = await openPrimaryLibrary({
      'a.jpg': MEDIA.photo,
      'b.jpg': MEDIA.photo,
    });
    const laptop = pairDevice(hostDb, 'laptop');
    const sawA = await identityOf(root, 'a.jpg');
    const sawB = await identityOf(root, 'b.jpg');
    await writeFile(path.join(root, 'a.jpg'), makeBytes(1234));

    sendNotes(hostDb, laptop, [
      makeNote(laptop, { file: sawA, kind: 'rate-file', rating: 3 }),
      makeNote(laptop, { file: { ...sawB, path: 'gone.jpg' }, kind: 'rate-file', rating: 3 }),
      makeNote(laptop, { file: sawB, kind: 'rate-file', rating: 1 }),
    ]);
    await applyNotes(notes);

    expect(resultsOf(hostDb, laptop).map(({ outcome }) => outcome)).toEqual([
      expect.objectContaining({ kind: 'set-aside', reason: 'changed-outside' }),
      expect.objectContaining({ kind: 'set-aside', reason: 'missing' }),
      { kind: 'applied' },
    ]);
  });

  it('renames to a free name when the one asked for is taken', async () => {
    const { hostDb, notes, root } = await openPrimaryLibrary({
      'Beach.jpg': MEDIA.photo,
      'IMG_1.jpg': MEDIA.photo,
    });
    const laptop = pairDevice(hostDb, 'laptop');
    sendNotes(hostDb, laptop, [
      makeNote(laptop, {
        file: await identityOf(root, 'IMG_1.jpg'),
        kind: 'rename-file',
        newName: 'beach.jpg',
      }),
    ]);
    await applyNotes(notes);

    expect((await readdir(root)).filter((name) => !name.startsWith('.')).toSorted()).toEqual([
      'Beach.jpg',
      'beach (2).jpg',
    ]);
  });

  it('sets aside a Trash note whose scope covers other files now', async () => {
    const { hostDb, notes, root } = await openPrimaryLibrary({
      'Trips/old-1.jpg': MEDIA.photo,
      'Trips/old-2.jpg': MEDIA.photo,
    });
    const laptop = pairDevice(hostDb, 'laptop');
    const planned = await identityOf(root, 'Trips/old-1.jpg');
    sendNotes(hostDb, laptop, [
      makeNote(laptop, {
        kind: 'trash',
        planHash: hashTrashPlan([planned.path]),
        plannedEntries: [planned],
        scope: {
          decisions: {},
          defaults: TRASH_DEFAULTS,
          depth: 'direct',
          filter: emptyFilter(),
          folderPath: 'Trips',
          search: 'old',
        },
      }),
    ]);
    await applyNotes(notes);

    expect(resultsOf(hostDb, laptop)[0]?.outcome).toMatchObject({
      kind: 'set-aside',
      reason: 'plan-changed',
    });
    expect((await readdir(path.join(root, 'Trips'))).toSorted()).toEqual([
      'old-1.jpg',
      'old-2.jpg',
    ]);
  });
});
