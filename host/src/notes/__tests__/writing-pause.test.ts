import {
  applyNotes,
  MEDIA,
  openPrimaryLibrary,
  writeLibraryFiles,
} from '#notes/__tests__/primary-library';
import {
  identityOf,
  makeNote,
  pairDevice,
  resultsOf,
  sendNotes,
} from '#notes/__tests__/test-notes';
import type { ChangedPhoto, HostNotes } from '#notes/host-notes';
import { makeTempFolder } from '#notes/uploads/__tests__/upload-temp';
import { readExif } from '@prism/media';
import { appendFile, readFile, stat, utimes, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { describe, expect, it, vi } from 'vitest';

const DAY_MS = 24 * 60 * 60 * 1000;
const WATCHER = { interval: 100, timeout: 15_000 };
/** Each test waits for the watcher, which can take seconds on a busy machine. */
const WAITS_FOR_WATCHER = { timeout: 30_000 };

/** Every photo the watcher's changes have been checked for whole rewrites, as it checks them. */
function watchChecks(notes: HostNotes): ChangedPhoto[] {
  const checked: ChangedPhoto[] = [];
  const check = notes.checkForWholeRewrites.bind(notes);
  vi.spyOn(notes, 'checkForWholeRewrites').mockImplementation((photos) => {
    checked.push(...photos);
    check(photos);
  });
  return checked;
}

/** Waits until the watcher has checked the photo at `photoPath` as `size` bytes long. */
async function waitForCheckOf(checked: ChangedPhoto[], photoPath: string, size: number) {
  await expect
    .poll(
      () => checked.some(({ path: id, after }) => id === photoPath && after.sizeBytes === size),
      WATCHER,
    )
    .toBe(true);
}

describe('the read-only fallback', () => {
  it(
    'stops writing when a settled photo is rewritten whole in place, holding notes until an owner turns it back on',
    WAITS_FOR_WATCHER,
    async () => {
      const root = await makeTempFolder('prism-notes-pause-');
      await writeLibraryFiles(root, { 'beach.jpg': MEDIA.photo, 'old-build.jpg': MEDIA.photo });
      const yesterday = new Date(Date.now() - DAY_MS);
      await utimes(path.join(root, 'old-build.jpg'), yesterday, yesterday);
      const { hostDb, notes } = await openPrimaryLibrary({}, { root });
      const laptop = pairDevice(hostDb, 'laptop');

      // An older Mac build writes a rating over the share: the same file, written again, longer.
      await appendFile(path.join(root, 'old-build.jpg'), Buffer.alloc(512));
      await expect
        .poll(() => notes.writing.state, WATCHER)
        .toMatchObject({ kind: 'paused', path: 'old-build.jpg' });

      sendNotes(hostDb, laptop, [
        makeNote(laptop, {
          file: await identityOf(root, 'beach.jpg'),
          kind: 'rate-file',
          rating: 4,
        }),
      ]);
      await applyNotes(notes);
      expect(notes.applier.waitOf('laptop')).toEqual({ kind: 'writing-paused' });
      expect(resultsOf(hostDb, laptop)).toEqual([]);
      expect((await readExif(path.join(root, 'beach.jpg'))).rating).toBeUndefined();

      notes.writing.resume();
      await applyNotes(notes);

      expect(resultsOf(hostDb, laptop).map(({ outcome }) => outcome)).toEqual([
        { kind: 'applied' },
      ]);
      expect((await readExif(path.join(root, 'beach.jpg'))).rating).toBe(4);
    },
  );

  it(
    'keeps writing while a photo is copied in, growing in steps the watcher sees',
    WAITS_FOR_WATCHER,
    async () => {
      const { notes, root, runtime } = await openPrimaryLibrary({ 'beach.jpg': MEDIA.photo });
      const checked = watchChecks(notes);
      const bytes = await readFile(MEDIA.photo);
      const file = path.join(root, 'arriving.jpg');
      const firstPart = Math.floor(bytes.byteLength / 3);

      await writeFile(file, bytes.subarray(0, firstPart));
      await expect
        .poll(
          async () => (await runtime.library.listedEntry('arriving.jpg'))?.metadata?.size,
          WATCHER,
        )
        .toBe(firstPart);
      await appendFile(file, bytes.subarray(firstPart));
      await waitForCheckOf(checked, 'arriving.jpg', bytes.byteLength);

      expect(notes.writing.state).toEqual({ kind: 'writing' });
    },
  );

  it(
    'keeps writing through its own ratings, swapped in or in place',
    WAITS_FOR_WATCHER,
    async () => {
      const { hostDb, notes, root } = await openPrimaryLibrary({ 'beach.jpg': MEDIA.photo });
      const checked = watchChecks(notes);
      const laptop = pairDevice(hostDb, 'laptop');
      const saw = await identityOf(root, 'beach.jpg');
      // The first rating needs room in the photo's XMP, so it is swapped in; the second fits in place.
      const now = Date.now();
      sendNotes(hostDb, laptop, [
        makeNote(
          laptop,
          { file: saw, kind: 'rate-file', rating: 3 },
          { counter: 0, wallTimeMs: now },
        ),
        makeNote(
          laptop,
          { file: saw, kind: 'rate-file', rating: 5 },
          { counter: 1, wallTimeMs: now },
        ),
      ]);
      await applyNotes(notes);
      const { size } = await stat(path.join(root, 'beach.jpg'));
      await waitForCheckOf(checked, 'beach.jpg', size);

      expect(resultsOf(hostDb, laptop).map(({ outcome }) => outcome.kind)).toEqual([
        'applied',
        'applied',
      ]);
      expect(notes.writing.state).toEqual({ kind: 'writing' });
    },
  );
});
