import {
  applyNotes,
  identityOf,
  makeNote,
  MEDIA,
  openPrimaryLibrary,
  pairDevice,
  resultsOf,
  sendNotes,
} from '#notes/__tests__/primary-library';
import { readExif } from '@prism/media';
import { appendFile } from 'node:fs/promises';
import path from 'node:path';
import { describe, expect, it } from 'vitest';

describe('the read-only fallback', () => {
  it('stops writing when a photo is rewritten whole in place, holding notes until an owner turns it back on', async () => {
    const { hostDb, notes, root } = await openPrimaryLibrary({
      'beach.jpg': MEDIA.photo,
      'old-build.jpg': MEDIA.smallPhoto,
    });
    const laptop = pairDevice(hostDb, 'laptop');

    // An older Mac build writes a rating over the share: the same file, written again, longer.
    await appendFile(path.join(root, 'old-build.jpg'), Buffer.alloc(512));
    await expect
      .poll(() => notes.writing.state, { interval: 100, timeout: 15_000 })
      .toMatchObject({ kind: 'paused', path: 'old-build.jpg' });

    sendNotes(hostDb, laptop, [
      makeNote(laptop, { file: await identityOf(root, 'beach.jpg'), kind: 'rate-file', rating: 4 }),
    ]);
    await applyNotes(notes);
    expect(notes.applier.waitOf('laptop')).toEqual({ kind: 'writing-paused' });
    expect(resultsOf(hostDb, laptop)).toEqual([]);
    expect((await readExif(path.join(root, 'beach.jpg'))).rating).toBeUndefined();

    notes.writing.resume();
    await applyNotes(notes);

    expect(resultsOf(hostDb, laptop).map(({ outcome }) => outcome)).toEqual([{ kind: 'applied' }]);
    expect((await readExif(path.join(root, 'beach.jpg'))).rating).toBe(4);
  });

  it('keeps writing through its own ratings, in place or swapped in', async () => {
    const { hostDb, notes, root } = await openPrimaryLibrary({
      'a.jpg': MEDIA.photo,
      'b.jpg': MEDIA.smallPhoto,
    });
    const laptop = pairDevice(hostDb, 'laptop');
    sendNotes(hostDb, laptop, [
      makeNote(laptop, { file: await identityOf(root, 'a.jpg'), kind: 'rate-file', rating: 3 }),
      makeNote(laptop, { file: await identityOf(root, 'b.jpg'), kind: 'rate-file', rating: 1 }),
    ]);
    await applyNotes(notes);
    // Long enough for the watcher to report the host's own writes.
    await new Promise((resolve) => {
      setTimeout(resolve, 1500);
    });

    expect(resultsOf(hostDb, laptop).map(({ outcome }) => outcome.kind)).toEqual([
      'applied',
      'applied',
    ]);
    expect(notes.writing.state).toEqual({ kind: 'writing' });
  });
});
