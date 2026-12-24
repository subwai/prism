import { type FakeFile, FakePrimary, stateOf, targetOf } from '#mirror/__tests__/fake-primary';
import {
  checkOnce,
  makeTestMirror,
  makeTestPuller,
  readKeptFiles,
  readLibrary,
} from '#mirror/__tests__/test-mirror';
import { findMirrorProgress } from '#repositories/mirror-progress';
import { MASS_CHANGE_FILE_LIMIT } from '@prism/sync';
import { mkdir, rename, rm, stat } from 'node:fs/promises';
import path from 'node:path';
import { describe, expect, test } from 'vitest';

const BEACH: FakeFile = { content: 'a photo of a beach', modifiedTimeMs: 1_700_000_000_123 };
const FOREST: FakeFile = { content: 'a photo of a forest', modifiedTimeMs: 1_700_000_100_000 };

test('says when it can’t reach the primary, and carries on once told to check again', async () => {
  const [mirror, primary] = [await makeTestMirror(), new FakePrimary()];
  primary.addFile('beach.jpg', BEACH);
  let isReachable = false;
  const puller = makeTestPuller(mirror, {
    connect: () => {
      if (!isReachable) {
        throw new Error('Nothing answers.');
      }
      return primary.connect();
    },
  });
  await puller.underWay;
  expect(puller.problem).toEqual({ kind: 'unreachable', message: 'Nothing answers.' });

  isReachable = true;
  puller.checkAgain();
  expect(puller.problem).toBeNull();
  await puller.underWay;
  expect(await readLibrary(mirror)).toEqual({ 'beach.jpg': BEACH.content });
  await puller.close();
});

describe('following the log', () => {
  test('copies new files with their modified times, and new folders', async () => {
    const [mirror, primary] = [await makeTestMirror(), new FakePrimary()];
    primary.addFile('Trips/beach.jpg', BEACH);
    primary.addFile('empty.jpg', { content: '', modifiedTimeMs: 1000 });
    primary.log({ kind: 'add-folder', path: 'Trips/Later' });

    expect(await checkOnce(mirror, primary)).toBeNull();
    expect(await readLibrary(mirror)).toEqual({
      'Trips/beach.jpg': BEACH.content,
      'empty.jpg': '',
    });
    const copy = await stat(path.join(mirror.folder, 'Trips/beach.jpg'));
    expect(copy.mtimeMs).toBeCloseTo(BEACH.modifiedTimeMs, 0);
    expect((await stat(path.join(mirror.folder, 'Trips/Later'))).isDirectory()).toBe(true);
  });

  test('copies a file under its new name when it moved before the mirror got to it', async () => {
    const [mirror, primary] = [await makeTestMirror(), new FakePrimary()];
    primary.addFile('Trips 🎉/beach.jpg', BEACH);
    primary.files.delete('Trips 🎉/beach.jpg');
    primary.files.set('Holidays/beach.jpg', BEACH);
    primary.log({
      fromPath: 'Trips 🎉',
      kind: 'move',
      target: { fileCount: 1, kind: 'folder' },
      toPath: 'Holidays',
    });

    expect(await checkOnce(mirror, primary)).toBeNull();
    expect(await readLibrary(mirror)).toEqual({ 'Holidays/beach.jpg': BEACH.content });
  });

  test('moves, trashes and puts back without copying anything again', async () => {
    const [mirror, primary] = [await makeTestMirror(), new FakePrimary()];
    primary.addFile('beach.jpg', BEACH);
    await checkOnce(mirror, primary);
    const target = targetOf(BEACH);
    primary.log({ fromPath: 'beach.jpg', kind: 'move', target, toPath: 'Trips/beach.jpg' });
    primary.log({
      fromPath: 'Trips/beach.jpg',
      kind: 'trash',
      target,
      trashPath: '.prism-trash/Trips/beach.jpg',
    });
    await checkOnce(mirror, primary);
    expect(await readLibrary(mirror)).toEqual({ '.prism-trash/Trips/beach.jpg': BEACH.content });

    primary.log({
      kind: 'put-back',
      target,
      toPath: 'Trips/beach.jpg',
      trashPath: '.prism-trash/Trips/beach.jpg',
    });
    expect(await checkOnce(mirror, primary)).toBeNull();
    expect(await readLibrary(mirror)).toEqual({ 'Trips/beach.jpg': BEACH.content });
    expect(primary.byteRequests).toHaveLength(1);
  });

  test('changes a file in the Trash, and has the change once it is put back', async () => {
    const [mirror, primary] = [await makeTestMirror(), new FakePrimary()];
    primary.addFile('beach.jpg', BEACH);
    await checkOnce(mirror, primary);
    const trashPath = '.prism-trash/batch/beach.jpg';
    const rated = { content: 'a photo of a beach, 4 stars', modifiedTimeMs: 1_700_000_200_000 };
    primary.files.delete('beach.jpg');
    primary.files.set(trashPath, rated);
    primary.log({ fromPath: 'beach.jpg', kind: 'trash', target: targetOf(BEACH), trashPath });
    primary.log({
      after: stateOf(rated),
      before: stateOf(BEACH),
      kind: 'change-file',
      patch: null,
      path: trashPath,
    });
    expect(await checkOnce(mirror, primary)).toBeNull();
    expect(await readLibrary(mirror)).toEqual({ [trashPath]: rated.content });

    // Put Back over a share reaches the log as a new file, as the primary's watcher finds it.
    primary.addFile('beach.jpg', rated);
    expect(await checkOnce(mirror, primary)).toBeNull();
    expect(await readLibrary(mirror)).toMatchObject({ 'beach.jpg': rated.content });
  });

  test('renames a file when only the case of its name changes', async () => {
    const [mirror, primary] = [await makeTestMirror(), new FakePrimary()];
    primary.addFile('beach.jpg', BEACH);
    primary.files.set('Beach.JPG', BEACH);
    await checkOnce(mirror, primary);
    const target = targetOf(BEACH);
    primary.log({ fromPath: 'beach.jpg', kind: 'move', target, toPath: 'Beach.JPG' });

    expect(await checkOnce(mirror, primary)).toBeNull();
    expect(await readLibrary(mirror)).toEqual({ 'Beach.JPG': BEACH.content });
    expect(await readKeptFiles(mirror)).toEqual({});
  });

  test('keeps the file it deletes, and the one it replaces', async () => {
    const [mirror, primary] = [await makeTestMirror(), new FakePrimary()];
    primary.addFile('beach.jpg', BEACH);
    primary.addFile('forest.jpg', FOREST);
    await checkOnce(mirror, primary);
    const cropped = { content: 'half a beach', modifiedTimeMs: 1_700_000_200_000 };
    primary.files.set('beach.jpg', cropped);
    primary.log({
      after: stateOf(cropped),
      before: stateOf(BEACH),
      kind: 'change-file',
      patch: null,
      path: 'beach.jpg',
    });
    primary.log({ kind: 'delete', path: 'forest.jpg', target: targetOf(FOREST) });

    expect(await checkOnce(mirror, primary)).toBeNull();
    expect(await readLibrary(mirror)).toEqual({ 'beach.jpg': cropped.content });
    expect(await readKeptFiles(mirror)).toEqual({
      'beach.jpg': BEACH.content,
      'forest.jpg': FOREST.content,
    });
  });

  test('applies an entry again when it was cut off before recording it', async () => {
    const [mirror, primary] = [await makeTestMirror(), new FakePrimary()];
    primary.addFile('Trips/beach.jpg', BEACH);
    await checkOnce(mirror, primary);
    primary.log({
      fromPath: 'Trips',
      kind: 'move',
      target: { fileCount: 1, kind: 'folder' },
      toPath: 'Holidays',
    });
    // As if the mirror had stopped right after making the move.
    await rename(path.join(mirror.folder, 'Trips'), path.join(mirror.folder, 'Holidays'));

    expect(await checkOnce(mirror, primary)).toBeNull();
    expect(await readLibrary(mirror)).toEqual({ 'Holidays/beach.jpg': BEACH.content });
  });
});

describe('stopping', () => {
  test('waits for an owner before a mass delete, and counts again after it', async () => {
    const [mirror, primary] = [await makeTestMirror(), new FakePrimary()];
    primary.addFile('Trips/beach.jpg', BEACH);
    const fileCount = MASS_CHANGE_FILE_LIMIT + 1;
    primary.log({ kind: 'delete', path: 'Trips', target: { fileCount, kind: 'folder' } });
    const puller = makeTestPuller(mirror, primary);
    await puller.underWay;
    expect(puller.problem).toEqual({ fileCount, kind: 'mass-delete', throughSequence: 2 });

    primary.log({ kind: 'delete', path: 'Later', target: { fileCount, kind: 'folder' } });
    puller.approveMassChange(2);
    expect(puller.problem).toBeNull();
    await puller.underWay;
    expect(findMirrorProgress(mirror.db).lastApplied?.sequence).toBe(2);
    expect(puller.problem).toEqual({ fileCount, kind: 'mass-delete', throughSequence: 3 });
    await puller.close();
  });

  test('changes nothing while its disk is unplugged', async () => {
    const [mirror, primary] = [await makeTestMirror(), new FakePrimary()];
    primary.addFile('beach.jpg', BEACH);
    await checkOnce(mirror, primary);
    primary.log({ kind: 'delete', path: 'beach.jpg', target: targetOf(BEACH) });
    // What an unplugged disk leaves: an empty folder where it was.
    await rm(mirror.folder, { recursive: true });
    await mkdir(mirror.folder);

    expect(await checkOnce(mirror, primary)).toEqual({ kind: 'folder-missing' });
    expect(findMirrorProgress(mirror.db).lastApplied?.sequence).toBe(1);
  });

  test('stops where the log can’t be followed', async () => {
    const mirror = await makeTestMirror();
    const primary = new FakePrimary();
    primary.addFile('beach.jpg', BEACH);
    await checkOnce(mirror, primary);

    // A log that starts again is one this mirror got further than.
    const restarted = new FakePrimary();
    restarted.records = primary.records;
    expect(await checkOnce(mirror, restarted)).toEqual({ kind: 'broken-log' });
    restarted.addFile('other.jpg', BEACH);
    restarted.addFile('another.jpg', BEACH);
    expect(await checkOnce(mirror, restarted)).toEqual({ kind: 'broken-log' });

    primary.addFile('forest.jpg', FOREST);
    primary.entryTexts[1] = JSON.stringify({ formatVersion: 99 });
    expect(await checkOnce(mirror, primary)).toEqual({ kind: 'needs-update' });
    expect(await readLibrary(mirror)).toEqual({ 'beach.jpg': BEACH.content });
  });

  test('takes nothing from a host its owners didn’t name as the primary', async () => {
    const [mirror, primary] = [await makeTestMirror(), new FakePrimary()];
    primary.addFile('beach.jpg', BEACH);
    primary.peerFingerprint = `sha256:${'b'.repeat(64)}`;
    expect(await checkOnce(mirror, primary)).toEqual({ kind: 'not-the-primary' });

    const [record] = primary.records;
    primary.records = record ? [{ ...record, signature: 'AAAA' }] : [];
    const newMirror = await makeTestMirror();
    expect(await checkOnce(newMirror, primary)).toMatchObject({ kind: 'untrusted-primary' });
    expect(await readLibrary(newMirror)).toEqual({});
  });
});
