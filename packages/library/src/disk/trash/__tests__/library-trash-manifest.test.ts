import {
  decodeManifest,
  encodeManifest,
  type PrismTrashManifest,
  readManifest,
} from '#disk/trash/batch-manifest';
import { PrismTrashBatch } from '#disk/trash/prism-trash-batch';
import { PhotoLibrary } from '#library/library';
import { putBackBatch } from '#trash/undo';
import { emptyFilter } from '@prism/shared';
import { mkdir, mkdtemp, readdir, readFile, realpath, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { expect, onTestFinished, test } from 'vitest';

// Version 2 manifests are kept in the library's own Trash, which a Mac over the share and a
// Windows host both read, so each must read what the other wrote.

const TRASHED_AT = '2026-11-12T14:03:22.000Z';
const WINDOWS_ROOT = String.raw`D:\Photos`;
const MAC_ROOT = '/Volumes/photos/Photos';
// "é" as two characters, a letter and its accent, as macOS has often written names.
const DECOMPOSED = 'Cafe\u0301.jpg';

/** A batch of the library's Trash at `root`, as the system with `paths` names everything. */
function batchAt(root: string, paths: path.PlatformPath): PrismTrashManifest {
  return {
    items: [
      {
        at: paths.join('2019', 'Beach', 'a.jpg'),
        from: paths.join(root, '2019', 'Beach', 'a.jpg'),
        sidecarName: 'a.xmp',
      },
      { at: DECOMPOSED, from: paths.join(root, DECOMPOSED) },
    ],
    top: root,
    trashedAt: TRASHED_AT,
    version: 2,
    view: { filter: emptyFilter(), folder: paths.join('2019', 'Beach'), search: '' },
  };
}

/** A new empty folder standing in for a library's root, by its real path. */
async function emptyLibrary() {
  const made = await mkdtemp(path.join(tmpdir(), 'prism-library-'));
  const root = await realpath(made);
  onTestFinished(() => rm(root, { force: true, recursive: true }));
  return root;
}

/** The manifest of the batch at `dir`, as kept on the disk. */
async function manifestFileOf(dir: string): Promise<unknown> {
  const text = await readFile(path.join(dir, 'manifest.json'), 'utf8');
  return JSON.parse(text);
}

test('a batch a Windows host wrote is read on a Mac by its own path to the library', () => {
  const written = encodeManifest(batchAt(WINDOWS_ROOT, path.win32), path.win32);

  expect(written).toEqual({
    items: [],
    libraryItems: [
      { at: '2019/Beach/a.jpg', from: '2019/Beach/a.jpg', sidecarName: 'a.xmp' },
      { at: DECOMPOSED, from: DECOMPOSED },
    ],
    trashedAt: TRASHED_AT,
    version: 2,
    view: { filter: emptyFilter(), folder: '2019/Beach', search: '' },
  });
  expect(decodeManifest(written, MAC_ROOT, path.posix)).toEqual(batchAt(MAC_ROOT, path.posix));
});

test('a batch a Mac wrote is read on a Windows host by its own path to the library', () => {
  const written = encodeManifest(batchAt(MAC_ROOT, path.posix), path.posix);

  expect(written).toEqual(encodeManifest(batchAt(WINDOWS_ROOT, path.win32), path.win32));
  expect(decodeManifest(written, WINDOWS_ROOT, path.win32)).toEqual(
    batchAt(WINDOWS_ROOT, path.win32),
  );
});

test('names keep their exact characters, never normalized', () => {
  const written = encodeManifest(batchAt(MAC_ROOT, path.posix), path.posix);
  const [, cafe] = decodeManifest(written, WINDOWS_ROOT, path.win32).items;

  expect(cafe?.at).toBe(DECOMPOSED);
  expect(cafe?.at).not.toBe(DECOMPOSED.normalize('NFC'));
});

test('a manifest that names a place outside the library is refused, never followed', () => {
  for (const unsafe of ['../outside.jpg', '/etc/passwd', 'C:/Windows/a.jpg', '2019//a.jpg']) {
    const written = {
      items: [] as [],
      libraryItems: [{ at: 'a.jpg', from: unsafe }],
      trashedAt: TRASHED_AT,
      version: 2 as const,
    };
    expect(() => decodeManifest(written, MAC_ROOT, path.posix)).toThrow();
  }
  for (const unsafe of ['../a.xmp', 'Trips/a.xmp', '/a.xmp']) {
    const written = {
      items: [] as [],
      libraryItems: [{ at: 'a.jpg', from: 'a.jpg', sidecarName: unsafe }],
      trashedAt: TRASHED_AT,
      version: 2 as const,
    };
    expect(() => decodeManifest(written, MAC_ROOT, path.posix)).toThrow();
  }
});

test('a manifest from a newer Prism is refused rather than guessed at', () => {
  const newer = { items: [], trashedAt: TRASHED_AT, version: 3 } as unknown as Parameters<
    typeof decodeManifest
  >[0];

  expect(() => decodeManifest(newer, MAC_ROOT, path.posix)).toThrow('written by a newer Prism');
});

// On Windows a name can't hold a backslash at all.
test.skipIf(process.platform === 'win32')(
  'a name with a backslash never goes into the library’s Trash, as Windows couldn’t read it',
  async () => {
    const root = await emptyLibrary();
    await writeFile(path.join(root, String.raw`a\b.jpg`), 'a');
    const batch = await PrismTrashBatch.openInLibrary(root);

    await expect(batch.put(path.join(root, String.raw`a\b.jpg`))).rejects.toThrow(
      'has a slash in a name',
    );
    expect(await readdir(root)).toContain(String.raw`a\b.jpg`);
  },
);

test('a batch another system wrote by library paths is put back here', async () => {
  const root = await emptyLibrary();
  // Laid out and recorded as a host on the other system leaves it: `/` between folders.
  const batch = path.join(root, '.prism-trash', '2026-11-12T14-03-22Z');
  await mkdir(path.join(batch, '2019', 'Beach'), { recursive: true });
  await writeFile(path.join(batch, '2019', 'Beach', 'a.jpg'), 'a');
  await writeFile(path.join(batch, DECOMPOSED), 'cafe');
  const written = encodeManifest(batchAt(WINDOWS_ROOT, path.win32), path.win32);
  await writeFile(path.join(batch, 'manifest.json'), JSON.stringify(written));
  const library = PhotoLibrary.open(root);
  onTestFinished(() => library.close());

  expect((await readManifest(batch)).items).toEqual(batchAt(root, path).items);
  await expect(putBackBatch(library, batch)).resolves.toEqual({ renamed: [], restored: 2 });

  expect(await readFile(path.join(root, '2019', 'Beach', 'a.jpg'), 'utf8')).toBe('a');
  expect(await readdir(root)).toContain(DECOMPOSED);
  expect(await readdir(root)).not.toContain('.prism-trash');
});

test('a run into the library’s Trash records it by library paths, and puts it back', async () => {
  const root = await emptyLibrary();
  await mkdir(path.join(root, '2019'));
  await writeFile(path.join(root, '2019', 'a.jpg'), 'a');
  const batch = await PrismTrashBatch.openInLibrary(root, { date: new Date(TRASHED_AT) });
  await batch.put(path.join(root, '2019', 'a.jpg'));
  await batch.keepSaved();
  const library = PhotoLibrary.open(root);
  onTestFinished(() => library.close());

  expect(await manifestFileOf(batch.dir)).toEqual({
    items: [],
    libraryItems: [{ at: '2019/a.jpg', from: '2019/a.jpg' }],
    trashedAt: TRASHED_AT,
    version: 2,
  });
  await expect(putBackBatch(library, batch.dir)).resolves.toMatchObject({ restored: 1 });
  expect(await readFile(path.join(root, '2019', 'a.jpg'), 'utf8')).toBe('a');
});
