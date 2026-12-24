import { type FakeFile, FakePrimary, LIBRARY_ID, owner } from '#mirror/__tests__/fake-primary';
import {
  checkOnce,
  DAY_MS,
  makeNewMirror,
  makeTestFolder,
  MIRROR_KEY,
  NOW_MS,
  readKeptFiles,
  readLibrary,
} from '#mirror/__tests__/test-mirror';
import { setModifiedTime } from '#mirror/files/file-state';
import { claimExistingCopy } from '#mirror/mirror-folder';
import {
  signOwnersFirstRecord,
  signOwnersHandoverRecord,
} from '#operations/__tests__/test-operations';
import { mkdir, stat, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { expect, test } from 'vitest';

// A mirror started from a copy of the library that someone made by hand, such as on a disk.

const BEACH: FakeFile = { content: 'a photo of a beach', modifiedTimeMs: 1_700_000_001_987 };
const FOREST: FakeFile = { content: 'a photo of a forest', modifiedTimeMs: 1_700_000_100_123 };

/** A mirror that took over a folder holding `files`, whose clock can be moved on. */
async function mirrorOfCopy(files: Record<string, FakeFile>) {
  const folder = await makeTestFolder();
  await mkdir(path.join(folder, 'Trips'));
  for (const [name, { content, modifiedTimeMs }] of Object.entries(files)) {
    // oxlint-disable-next-line no-await-in-loop -- there are only a few
    await writeFile(path.join(folder, name), content);
    // oxlint-disable-next-line no-await-in-loop
    await setModifiedTime(path.join(folder, name), modifiedTimeMs);
  }
  const identity = { libraryId: LIBRARY_ID, mirrorHostId: 'mirror-1' };
  expect(
    await claimExistingCopy(folder, identity, { isOnRoundingDisk: () => Promise.resolve(false) }),
  ).toBeNull();
  const clock = { nowMs: NOW_MS };
  return { clock, mirror: await makeNewMirror({ folder, identity, nowMs: () => clock.nowMs }) };
}

/** `file` as a disk that keeps only every second second of a time would give it back. */
function rounded(file: FakeFile): FakeFile {
  return { ...file, modifiedTimeMs: Math.floor(file.modifiedTimeMs / 2000) * 2000 };
}

test('downloads only what differs, and gives rounded times back', async () => {
  const { mirror } = await mirrorOfCopy({
    'Trips/beach.jpg': rounded(BEACH),
    // The same size, but changed on the primary since it was copied.
    'edited.jpg': { ...FOREST, content: 'A photo of a forest' },
    // Copying stopped halfway through this one.
    'half.jpg': { ...FOREST, content: 'a photo' },
    'mine.jpg': BEACH,
  });
  const primary = new FakePrimary();
  primary.folders.add('Trips');
  primary.files
    .set('Trips/beach.jpg', BEACH)
    .set('edited.jpg', { ...FOREST, modifiedTimeMs: FOREST.modifiedTimeMs + 5000 })
    .set('half.jpg', FOREST)
    .set('missing.jpg', BEACH);

  expect(await checkOnce(mirror, primary)).toBeNull();
  expect(await readLibrary(mirror)).toEqual({
    'Trips/beach.jpg': BEACH.content,
    'edited.jpg': FOREST.content,
    'half.jpg': FOREST.content,
    'missing.jpg': BEACH.content,
  });
  expect(primary.byteRequests.map((request) => request.path).toSorted()).toEqual([
    'edited.jpg',
    'half.jpg',
    'missing.jpg',
  ]);
  const { mtimeMs } = await stat(path.join(mirror.folder, 'Trips/beach.jpg'));
  expect(Math.abs(mtimeMs - BEACH.modifiedTimeMs)).toBeLessThan(1);
  expect(await readKeptFiles(mirror)).toEqual({
    'edited.jpg': 'A photo of a forest',
    'half.jpg': 'a photo',
    'mine.jpg': BEACH.content,
  });
});

test('checks times strictly again after the first comparison', async () => {
  const { clock, mirror } = await mirrorOfCopy({ 'beach.jpg': rounded(BEACH) });
  const primary = new FakePrimary();
  primary.files.set('beach.jpg', BEACH);
  expect(await checkOnce(mirror, primary)).toBeNull();
  expect(primary.byteRequests).toEqual([]);

  await setModifiedTime(path.join(mirror.folder, 'beach.jpg'), BEACH.modifiedTimeMs - 1000);
  clock.nowMs += 7 * DAY_MS;
  expect(await checkOnce(mirror, primary)).toBeNull();
  expect(primary.byteRequests).toHaveLength(1);
});

test('is strict from the start with an old primary’s own files', async () => {
  const { mirror } = await mirrorOfCopy({ 'beach.jpg': rounded(BEACH) });
  const primary = new FakePrimary();
  primary.files.set('beach.jpg', BEACH);
  const first = signOwnersFirstRecord({ hostKey: MIRROR_KEY, libraryId: LIBRARY_ID, owner });
  const { peerFingerprint: hostKey } = primary;
  primary.records = [
    first,
    signOwnersHandoverRecord({ continuesAfter: null, hostKey, owner, previous: first }),
  ];

  expect(await checkOnce(mirror, primary)).toBeNull();
  expect(primary.byteRequests).toHaveLength(1);
});
