import {
  checkLibraryIdentity,
  LIBRARY_ID_FILE,
  LIBRARY_ID_VERSION,
  type LibraryIdRecord,
  parseLibraryIdRecord,
  readLibraryIdFile,
  readVolumeIdentity,
  writeLibraryIdFile,
} from '#disk/library-identity';
import { readFolder, readFolderNative } from '#disk/read-folder';
import { folder } from '#library/__tests__/launches';
import { PhotoLibrary } from '#library/library';
import { mkdir, readdir, readFile, rename, rm, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { expect, test } from 'vitest';

function sampleRecord(overrides: Partial<LibraryIdRecord> = {}): LibraryIdRecord {
  return {
    createdAt: '2026-12-10T12:00:00.000Z',
    everPrimary: true,
    libraryId: 'lib-test-123',
    noBackup: true,
    version: LIBRARY_ID_VERSION,
    ...overrides,
  };
}

test('readLibraryIdFile returns null when the file or folder does not exist', async () => {
  const root = await folder('lib-id-missing-');
  await expect(readLibraryIdFile(root)).resolves.toBeNull();
  await expect(readLibraryIdFile(path.join(root, 'does-not-exist'))).resolves.toBeNull();
});

test('writeLibraryIdFile writes a valid versioned file atomically and refuses to overwrite an existing one', async () => {
  const root = await folder('lib-id-write-');
  const first = sampleRecord();
  await writeLibraryIdFile(root, first);

  await expect(readLibraryIdFile(root)).resolves.toEqual(first);
  // No leftover temp files beside the ID file.
  expect(await readdir(root)).toEqual([LIBRARY_ID_FILE]);

  // Refuses to overwrite an existing ID file and leaves its contents intact.
  const replacement = sampleRecord({ everPrimary: false, libraryId: 'lib-other', noBackup: false });
  await expect(writeLibraryIdFile(root, replacement)).rejects.toMatchObject({ code: 'EEXIST' });
  await expect(readLibraryIdFile(root)).resolves.toEqual(first);
  expect(await readdir(root)).toEqual([LIBRARY_ID_FILE]);
});

test('parseLibraryIdRecord and readLibraryIdFile reject corrupt JSON, unknown versions, and invalid fields', async () => {
  const root = await folder('lib-id-invalid-');
  const idPath = path.join(root, LIBRARY_ID_FILE);

  await writeFile(idPath, '{not json', 'utf8');
  await expect(readLibraryIdFile(root)).rejects.toThrow(/not valid JSON/u);

  await writeFile(idPath, JSON.stringify({ ...sampleRecord(), version: 2 }), 'utf8');
  await expect(readLibraryIdFile(root)).rejects.toThrow(/Unsupported library ID file version 2/u);

  expect(() => parseLibraryIdRecord(null)).toThrow(/JSON object/u);
  expect(() => parseLibraryIdRecord([])).toThrow(/JSON object/u);
  expect(() => parseLibraryIdRecord({ ...sampleRecord(), libraryId: '   ' })).toThrow(/libraryId/u);
  expect(() =>
    parseLibraryIdRecord({ ...sampleRecord(), noBackup: 'yes' as unknown as boolean }),
  ).toThrow(/noBackup/u);
  expect(() =>
    parseLibraryIdRecord({ ...sampleRecord(), everPrimary: 1 as unknown as boolean }),
  ).toThrow(/everPrimary/u);
  expect(() => parseLibraryIdRecord({ ...sampleRecord(), createdAt: 'not-a-date' })).toThrow(
    /createdAt/u,
  );

  // Writing an invalid record rejects before touching the disk.
  const cleanRoot = await folder('lib-id-write-invalid-');
  await expect(writeLibraryIdFile(cleanRoot, { ...sampleRecord(), libraryId: '' })).rejects.toThrow(
    /libraryId/u,
  );
  expect(await readdir(cleanRoot)).toEqual([]);
});

test('opening a plain folder never creates a library ID file and ignores an existing one in listings', async () => {
  const root = await folder('lib-id-plain-');
  await writeFile(path.join(root, 'photo.jpg'), 'pixels');

  const plain = PhotoLibrary.open(root);
  try {
    await plain.checkEveryFolder();
  } finally {
    await plain.close();
  }
  expect(await readdir(root)).toEqual(['photo.jpg']);

  // Once an owner writes the ID file, neither reader nor PhotoLibrary lists it.
  await writeLibraryIdFile(root, sampleRecord());
  const resolve = (id: string) => Promise.resolve(path.join(root, id));
  const { signal } = new AbortController();

  const nodeNames: string[] = [];
  for await (const part of readFolder(root, '.', { resolve, signal })) {
    if (part.kind === 'entry') {
      nodeNames.push(part.entry.name);
    }
  }
  const nativeNames: string[] = [];
  for await (const part of readFolderNative(root, '.', { resolve, signal })) {
    if (part.kind === 'entry') {
      nativeNames.push(part.entry.name);
    }
  }

  expect(nodeNames).toEqual(['photo.jpg']);
  expect(nativeNames).toEqual(['photo.jpg']);
  // Confirm the file itself is still on disk.
  expect(await readFile(path.join(root, LIBRARY_ID_FILE), 'utf8')).toContain('lib-test-123');
});

test('checkLibraryIdentity (file) distinguishes online from missing folder, missing ID file, mismatch, and corrupt file', async () => {
  const root = await folder('lib-id-check-file-');
  const expected = { kind: 'file' as const, libraryId: 'lib-abc' };

  // Missing ID file in existing folder.
  await expect(checkLibraryIdentity(root, expected)).resolves.toMatchObject({
    kind: 'offline',
    reason: expect.stringContaining(LIBRARY_ID_FILE),
  });

  // Matching ID file -> online.
  await writeLibraryIdFile(root, sampleRecord({ libraryId: 'lib-abc' }));
  await expect(checkLibraryIdentity(root, expected)).resolves.toEqual({ kind: 'online' });

  // Mismatched ID -> offline.
  await expect(
    checkLibraryIdentity(root, { kind: 'file', libraryId: 'lib-different' }),
  ).resolves.toMatchObject({
    kind: 'offline',
    reason: expect.stringContaining('does not match'),
  });

  // Corrupt JSON -> offline.
  await writeFile(path.join(root, LIBRARY_ID_FILE), '{broken', 'utf8');
  await expect(checkLibraryIdentity(root, expected)).resolves.toMatchObject({
    kind: 'offline',
    reason: expect.stringContaining('not valid JSON'),
  });

  // Missing folder -> offline.
  await expect(checkLibraryIdentity(path.join(root, 'gone'), expected)).resolves.toMatchObject({
    kind: 'offline',
    reason: expect.stringContaining('not available'),
  });
});

test('checkLibraryIdentity (volume) catches missing folder, replaced root folder, and mismatched volume ID', async () => {
  const parent = await folder('lib-id-check-vol-');
  const root = path.join(parent, 'Library');
  await mkdir(root);

  const identity = await readVolumeIdentity(root);
  const expected = { kind: 'volume' as const, ...identity };

  await expect(checkLibraryIdentity(root, expected)).resolves.toEqual({ kind: 'online' });

  // Mismatched volume ID -> offline.
  await expect(
    checkLibraryIdentity(root, { ...expected, volumeId: `${identity.volumeId}-other` }),
  ).resolves.toMatchObject({
    kind: 'offline',
    reason: expect.stringContaining('expected volume'),
  });

  // Missing folder -> offline.
  await rename(root, `${root}-away`);
  await expect(checkLibraryIdentity(root, expected)).resolves.toMatchObject({
    kind: 'offline',
    reason: expect.stringContaining('not available'),
  });

  // Replaced with a brand-new empty folder at the same path (different rootFileId) -> offline.
  await mkdir(root);
  await expect(checkLibraryIdentity(root, expected)).resolves.toMatchObject({
    kind: 'offline',
    reason: expect.stringContaining('expected library root folder'),
  });

  // Restoring the original folder makes it online again.
  await rm(root, { recursive: true });
  await rename(`${root}-away`, root);
  await expect(checkLibraryIdentity(root, expected)).resolves.toEqual({ kind: 'online' });
});
