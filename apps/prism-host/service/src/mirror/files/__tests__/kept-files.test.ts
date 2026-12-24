import { makeTestMirror, NOW_MS, readKeptFiles, readLibrary } from '#mirror/__tests__/test-mirror';
import { cleanUpFormerMirror } from '#mirror/files/clean-up-former-mirror';
import { deleteExpiredKeptFiles, removeFromLibrary } from '#mirror/files/kept-files';
import { saveKeptDays } from '#repositories/kept-files-setting';
import { DAY_MS } from '@prism/shared';
import { writeFile } from 'node:fs/promises';
import path from 'node:path';
import { expect, test, vi } from 'vitest';

const { signal } = new AbortController();

test('keeps a removed file for its whole time, then deletes it', async () => {
  let nowMs = NOW_MS;
  const mirror = await makeTestMirror({ nowMs: () => nowMs });
  await writeFile(path.join(mirror.folder, 'beach.jpg'), 'a beach');
  await removeFromLibrary(mirror, 'beach.jpg');
  await writeFile(path.join(mirror.folder, 'beach.jpg'), 'another beach');

  nowMs = NOW_MS + 30 * DAY_MS;
  await deleteExpiredKeptFiles(mirror, signal);
  expect(await readKeptFiles(mirror)).toEqual({ 'beach.jpg': 'a beach' });

  nowMs = NOW_MS + 31 * DAY_MS;
  await deleteExpiredKeptFiles(mirror, signal);
  expect(await readKeptFiles(mirror)).toEqual({});
  expect(await readLibrary(mirror)).toEqual({ 'beach.jpg': 'another beach' });
});

test('an owner’s choice applies to files already kept', async () => {
  let nowMs = NOW_MS;
  const mirror = await makeTestMirror({ nowMs: () => nowMs });
  await writeFile(path.join(mirror.folder, 'beach.jpg'), 'a beach');
  await removeFromLibrary(mirror, 'beach.jpg');

  nowMs = NOW_MS + 31 * DAY_MS;
  saveKeptDays(mirror.db, 90);
  await deleteExpiredKeptFiles(mirror, signal);
  expect(await readKeptFiles(mirror)).toEqual({ 'beach.jpg': 'a beach' });

  saveKeptDays(mirror.db, 7);
  await deleteExpiredKeptFiles(mirror, signal);
  expect(await readKeptFiles(mirror)).toEqual({});
});

test('a mirror that became the primary still deletes what it kept, once it is time', async () => {
  let nowMs = NOW_MS;
  const mirror = await makeTestMirror({ nowMs: () => nowMs });
  await writeFile(path.join(mirror.folder, 'beach.jpg'), 'a beach');
  await removeFromLibrary(mirror, 'beach.jpg');
  await writeFile(path.join(mirror.folder, 'forest.jpg'), 'a forest');

  await cleanUpFormerMirror(mirror).close();
  expect(await readKeptFiles(mirror)).toEqual({ 'beach.jpg': 'a beach' });

  nowMs = NOW_MS + 31 * DAY_MS;
  const cleanUp = cleanUpFormerMirror(mirror);
  await vi.waitFor(async () => expect(await readKeptFiles(mirror)).toEqual({}), { interval: 5 });
  await cleanUp.close();
  expect(await readLibrary(mirror)).toEqual({ 'forest.jpg': 'a forest' });
});
