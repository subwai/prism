import { makeTestMirror, NOW_MS, readKeptFiles, readLibrary } from '#mirror/__tests__/test-mirror';
import { deleteExpiredKeptFiles, removeFromLibrary } from '#mirror/files/kept-files';
import { writeFile } from 'node:fs/promises';
import path from 'node:path';
import { expect, test } from 'vitest';

const DAY_MS = 24 * 60 * 60 * 1000;

test('keeps a removed file for its whole time, then deletes it', async () => {
  let nowMs = NOW_MS;
  const mirror = await makeTestMirror({ keptDays: 30, nowMs: () => nowMs });
  await writeFile(path.join(mirror.folder, 'beach.jpg'), 'a beach');
  await removeFromLibrary(mirror, 'beach.jpg');
  await writeFile(path.join(mirror.folder, 'beach.jpg'), 'another beach');

  nowMs = NOW_MS + 30 * DAY_MS;
  await deleteExpiredKeptFiles(mirror);
  expect(await readKeptFiles(mirror)).toEqual({ 'beach.jpg': 'a beach' });

  nowMs = NOW_MS + 31 * DAY_MS;
  await deleteExpiredKeptFiles(mirror);
  expect(await readKeptFiles(mirror)).toEqual({});
  expect(await readLibrary(mirror)).toEqual({ 'beach.jpg': 'another beach' });
});

test('keeps nothing when told to keep files for 0 days', async () => {
  const mirror = await makeTestMirror({ keptDays: 0 });
  await writeFile(path.join(mirror.folder, 'beach.jpg'), 'a beach');
  await removeFromLibrary(mirror, 'beach.jpg');
  await removeFromLibrary(mirror, 'missing.jpg');
  expect(await readLibrary(mirror)).toEqual({});
  expect(await readKeptFiles(mirror)).toEqual({});
});
