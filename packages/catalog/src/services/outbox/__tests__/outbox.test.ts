import { details, entry } from '#__tests__/fixtures';
import {
  addNote,
  hostCatalogFiles,
  nextHostChange,
  openHostCatalog,
  seen,
  SIGNER,
  viewRows,
} from '#services/outbox/__tests__/outbox-fixtures';
import { buildSnapshotFromFile } from '#services/snapshots/build-snapshot';
import { restoreSnapshot } from '#services/snapshots/restore-snapshot';
import { fingerprintSpkiDer, readNote, readSignedNote } from '@prism/sync';
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { expect, test } from 'vitest';

const SIGNED_BY = {
  deviceId: SIGNER.deviceId,
  publicKeyFingerprint: fingerprintSpkiDer(Buffer.from(SIGNER.publicKeyDer)),
};

function fileHash(file: string) {
  return createHash('sha256').update(readFileSync(file)).digest('hex');
}

test('notes are numbered without gaps, signed, and sent oldest first', async () => {
  const catalog = openHostCatalog(hostCatalogFiles());
  const first = await addNote(catalog, { file: seen('a.jpg'), kind: 'rate-file', rating: 4 });
  const second = await addNote(catalog, { file: seen('b.jpg'), kind: 'rate-file', rating: 2 });

  const toSend = await catalog.call('notesToSend', 10);
  expect(toSend.map(({ sequence }) => sequence)).toEqual([1, 2]);
  expect(toSend.map(({ opId }) => opId)).toEqual([first.opId, second.opId]);
  const read = readSignedNote({ signedNote: toSend[1]?.signedNote, signer: SIGNED_BY });
  expect(read).toMatchObject({ kind: 'valid', note: { deviceId: 'laptop', sequence: 2 } });
  expect(await catalog.call('notesToSend', 1)).toHaveLength(1);
});

test('notes, adds and the clock survive closing and opening the catalog again', async () => {
  const files = hostCatalogFiles();
  const before = openHostCatalog(files);
  await addNote(before, { file: seen('a.jpg'), kind: 'rate-file', rating: 4 });
  await before.call('addFile', {
    file: {
      contentHash: 'sha256:0123456789abcdef',
      fileName: 'new.jpg',
      folderPath: '.',
      kind: 'image',
      localPath: '/tmp/new.jpg',
      modifiedMs: 5000,
      sizeBytes: 10,
    },
    signer: SIGNER,
  });
  const [, added] = await before.call('notesToSend', 10);
  await before.close();

  const after = openHostCatalog(files);
  const third = await addNote(after, { file: seen('b.jpg'), kind: 'rate-file', rating: 1 });
  const toSend = await after.call('notesToSend', 10);
  expect(toSend.map(({ sequence }) => sequence)).toEqual([1, 2, 3]);
  expect(toSend[1]?.opId).toBe(added?.opId);
  // The clock goes on from the last note's time, never back.
  const [, last] = toSend.map(({ signedNote }) => readNote(JSON.parse(signedNote.noteJson)));
  const newest = readNote(JSON.parse(third.signedNote.noteJson));
  if (last?.kind !== 'valid' || newest.kind !== 'valid') {
    throw new Error('Expected valid notes.');
  }
  expect(newest.note.clock.wallTimeMs).toBeGreaterThanOrEqual(last.note.clock.wallTimeMs);
  expect((await viewRows(after)).map(({ id }) => id)).toEqual(['new.jpg']);
});

test('an outbox holds one device’s notes', async () => {
  const catalog = openHostCatalog(hostCatalogFiles());
  await addNote(catalog, { file: seen('a.jpg'), kind: 'rate-file', rating: 4 });
  await expect(
    catalog.call('addNote', {
      edit: { file: seen('a.jpg'), kind: 'rate-file', rating: 1 },
      signer: { ...SIGNER, deviceId: 'desktop' },
    }),
  ).rejects.toThrow(/device laptop/u);
});

test('a confirmed note keeps showing until the catalog catches up, and then leaves the outbox', async () => {
  const files = hostCatalogFiles();
  const catalog = openHostCatalog(files);
  catalog.write({ entries: [entry('a.jpg')], kind: 'list' });
  await catalog.committed();
  await addNote(catalog, { file: seen('a.jpg'), kind: 'rate-file', rating: 4 });
  const change = await nextHostChange(catalog);

  await catalog.call('confirmNotes', { change, throughSequence: 1 });
  expect(await catalog.call('notesToSend', 10)).toEqual([]);
  expect(await viewRows(catalog)).toMatchObject([{ id: 'a.jpg', rating: 4 }]);

  // The host's change arrives, as a catch-up writes it.
  catalog.write({ details: [details('a.jpg', { rating: 5 })], kind: 'storeDetails' });
  await catalog.committed();
  expect(await viewRows(catalog)).toMatchObject([{ id: 'a.jpg', rating: 5 }]);
  await catalog.close();

  // Settled notes are removed as the catalog opens again.
  const reopened = openHostCatalog(files);
  expect(await reopened.call('notesToSend', 10)).toEqual([]);
  await addNote(reopened, { file: seen('a.jpg'), kind: 'rate-file', rating: 1 });
  expect((await reopened.call('notesToSend', 10)).map(({ sequence }) => sequence)).toEqual([2]);
});

test('a filed add shows from the outbox until the catalog has the file, and is then dropped', async () => {
  const catalog = openHostCatalog(hostCatalogFiles());
  const { opId } = await catalog.call('addFile', {
    file: {
      contentHash: 'sha256:0123456789abcdef',
      fileName: 'new.jpg',
      folderPath: '.',
      kind: 'image',
      localPath: '/tmp/new.jpg',
      modifiedMs: 5000,
      sizeBytes: 10,
    },
    signer: SIGNER,
  });
  const change = await nextHostChange(catalog);
  await catalog.call('confirmFiledAdds', { change, opIds: [opId] });
  expect(await catalog.call('dropSettledAdds')).toEqual([]);
  expect((await viewRows(catalog)).map(({ id }) => id)).toEqual(['new.jpg']);

  catalog.write({ entries: [entry('new.jpg')], kind: 'list' });
  await catalog.committed();
  expect((await viewRows(catalog)).map(({ id }) => id)).toEqual(['new.jpg']);
  expect(await catalog.call('dropSettledAdds')).toEqual([{ localPath: '/tmp/new.jpg', opId }]);
});

test('a snapshot swap replaces the catalog and leaves the outbox as it was', async () => {
  // The host's catalog, as Prism Host keeps it, with no outbox.
  const { file: hostFile } = hostCatalogFiles();
  const host = openHostCatalog({ file: hostFile, kind: 'standalone' });
  host.write({ entries: [entry('a.jpg'), entry('b.jpg')], kind: 'list' });
  await host.committed();
  const snapshotFile = path.join(path.dirname(hostFile), 'snapshot.zst');
  await host.close();
  await buildSnapshotFromFile(hostFile, { outputFile: snapshotFile });

  const files = hostCatalogFiles();
  const before = openHostCatalog(files);
  await addNote(before, { file: seen('a.jpg'), kind: 'rate-file', rating: 3 });
  await before.close();
  const outboxBefore = fileHash(files.outbox.file);

  await restoreSnapshot({ snapshotFile, targetFile: files.file });

  expect(fileHash(files.outbox.file)).toBe(outboxBefore);
  const after = openHostCatalog(files);
  expect(await viewRows(after)).toMatchObject([{ id: 'a.jpg', rating: 3 }, { id: 'b.jpg' }]);
  expect(await after.call('notesToSend', 10)).toHaveLength(1);
});

test('a catalog without an outbox refuses notes', async () => {
  const { file } = hostCatalogFiles();
  const catalog = openHostCatalog({ file, kind: 'standalone' });
  await expect(
    catalog.call('addNote', {
      edit: { file: seen('a.jpg'), kind: 'rate-file', rating: 1 },
      signer: SIGNER,
    }),
  ).rejects.toThrow(/no outbox/u);
});
