import { readManifest, saveManifest } from '#disk/trash/batch-manifest';
import { PrismTrashBatch } from '#disk/trash/prism-trash-batch';
import { moveBatchIntoLibraryTrash } from '#disk/trash/share-batch-move';
import { PhotoLibrary } from '#library/library';
import { putBackBatch } from '#trash/undo';
import * as fsNative from '@prism/fs-native';
import { emptyFilter } from '@prism/shared';
import {
  lstat,
  mkdir,
  mkdtemp,
  readdir,
  readFile,
  realpath,
  rm,
  writeFile,
} from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { expect, onTestFinished, test, vi } from 'vitest';

vi.mock('@prism/fs-native', async (original) => {
  const actual = await original<typeof fsNative>();
  return { ...actual, moveWithoutReplacing: vi.fn(actual.moveWithoutReplacing) };
});

const DATE = new Date('2026-11-12T14:03:22.500Z');
const BATCH = '2026-11-12T14-03-22Z';

function exists(file: string) {
  return lstat(file).then(
    () => true,
    () => false,
  );
}

/** Every file under `dir`, by its path from there, each with what it holds. */
async function filesIn(dir: string) {
  const found = await readdir(dir, { recursive: true, withFileTypes: true });
  const files = found
    .filter((entry) => entry.isFile())
    .map((entry) => path.join(entry.parentPath, entry.name));
  return Object.fromEntries(
    await Promise.all(
      files.map(async (file) => [path.relative(dir, file), await readFile(file, 'utf8')] as const),
    ),
  );
}

/** A temporary share holding `files`, by their paths from its top, each holding its own path. */
async function share(files: string[]) {
  const made = await mkdtemp(path.join(tmpdir(), 'prism-share-'));
  const top = await realpath(made);
  onTestFinished(() => rm(top, { force: true, recursive: true }));
  const root = path.join(top, 'Photos');
  await mkdir(root);
  for (const file of files) {
    await mkdir(path.join(top, path.dirname(file)), { recursive: true });
    await writeFile(path.join(top, file), file);
  }
  const library = PhotoLibrary.open(root);
  onTestFinished(() => library.close());
  return { library, root, shareTrash: path.join(top, '.prism-trash'), top };
}

/**
 * A batch of the Trash at the share's top, as Prism kept it before the library had an ID file,
 * holding `files`; its manifest is saved only if `saved`, as a run that stopped early leaves it.
 */
async function shareBatch(
  { root, top }: { root: string; top: string },
  files: string[],
  { saved = true } = {},
) {
  const batch = await PrismTrashBatch.open(root, { date: DATE, top });
  for (const file of files) {
    await batch.put(path.join(top, file));
  }
  if (saved) {
    await batch.keepSaved();
  }
  return batch.dir;
}

test('moves a batch into the library’s Trash, by entry IDs, and Put Back still works', async () => {
  const opened = await share(['Photos/a.jpg', 'Photos/2019/b.jpg', 'Photos/2019/c.jpg']);
  const batch = await shareBatch(opened, ['Photos/a.jpg', 'Photos/2019/b.jpg']);
  // One that went after the last save, as when the app quit mid-run.
  const late = await PrismTrashBatch.open(opened.root, { top: opened.top });
  await late.put(path.join(opened.top, 'Photos/2019/c.jpg'));

  await expect(moveBatchIntoLibraryTrash(batch, opened.root)).resolves.toEqual({
    kind: 'moved',
    to: path.join(opened.root, '.prism-trash', BATCH),
  });
  await expect(moveBatchIntoLibraryTrash(late.dir, opened.root)).resolves.toMatchObject({
    kind: 'moved',
  });

  const moved = path.join(opened.root, '.prism-trash', BATCH);
  expect(await exists(opened.shareTrash)).toBe(false);
  // Library paths with `/` on every system, and no full paths.
  const kept: unknown = JSON.parse(await readFile(path.join(moved, 'manifest.json'), 'utf8'));
  expect(kept).toEqual({
    items: [],
    libraryItems: [
      { at: 'a.jpg', from: 'a.jpg' },
      { at: '2019/b.jpg', from: '2019/b.jpg' },
    ],
    trashedAt: DATE.toISOString(),
    version: 2,
  });
  await expect(putBackBatch(opened.library, moved)).resolves.toEqual({
    renamed: [],
    restored: 2,
  });
  const lateMoved = path.join(opened.root, '.prism-trash', path.basename(late.dir));
  await expect(putBackBatch(opened.library, lateMoved)).resolves.toMatchObject({ restored: 1 });
  expect(await filesIn(opened.root)).toEqual({
    [path.join('2019', 'b.jpg')]: 'Photos/2019/b.jpg',
    [path.join('2019', 'c.jpg')]: 'Photos/2019/c.jpg',
    'a.jpg': 'Photos/a.jpg',
  });
  expect(await exists(path.join(opened.root, '.prism-trash'))).toBe(false);
});

test('keeps the view a batch came from, as a folder in the library', async () => {
  const opened = await share(['Photos/2019/a.jpg']);
  await mkdir(path.join(opened.top, 'Elsewhere'));
  const filter = emptyFilter();
  const inside = await PrismTrashBatch.open(opened.root, {
    date: DATE,
    top: opened.top,
    view: { filter, folder: path.join(opened.root, '2019'), search: 'a' },
  });
  await inside.put(path.join(opened.root, '2019', 'a.jpg'));
  await inside.keepSaved();

  const move = await moveBatchIntoLibraryTrash(inside.dir, opened.root);

  expect(move.kind).toBe('moved');
  expect((await readManifest(path.join(opened.root, '.prism-trash', BATCH))).view).toEqual({
    filter,
    folder: '2019',
    search: 'a',
  });
});

test('leaves a batch holding entries from outside the library where it is', async () => {
  const opened = await share(['Photos/a.jpg', 'Other/b.jpg']);
  const batch = await shareBatch(opened, ['Photos/a.jpg', 'Other/b.jpg']);
  const before = await filesIn(opened.shareTrash);

  await expect(moveBatchIntoLibraryTrash(batch, opened.root)).resolves.toEqual({
    kind: 'left',
    reason: 'It holds entries from outside the library.',
  });
  expect(await filesIn(opened.shareTrash)).toEqual(before);
  expect(await exists(path.join(opened.root, '.prism-trash'))).toBe(false);
});

test('never moves over a batch of the same name in the library’s Trash', async () => {
  const opened = await share(['Photos/a.jpg', 'Photos/b.jpg']);
  const batch = await shareBatch(opened, ['Photos/a.jpg']);
  const there = await PrismTrashBatch.open(opened.root, { date: DATE, top: opened.root });
  await there.put(path.join(opened.root, 'b.jpg'));
  await there.keepSaved();

  await expect(moveBatchIntoLibraryTrash(batch, opened.root)).resolves.toEqual({
    kind: 'moved',
    to: path.join(opened.root, '.prism-trash', `${BATCH}-2`),
  });
  expect(await filesIn(path.join(opened.root, '.prism-trash'))).toMatchObject({
    [path.join(BATCH, 'b.jpg')]: 'Photos/b.jpg',
    [path.join(`${BATCH}-2`, 'a.jpg')]: 'Photos/a.jpg',
  });
  expect((await readManifest(there.dir)).items).toEqual([
    { at: 'b.jpg', from: path.join(opened.root, 'b.jpg') },
  ]);
});

test('leaves a batch holding a file where its new manifest would go', async () => {
  const opened = await share(['Photos/manifest.json']);
  const batch = await shareBatch(opened, ['Photos/manifest.json']);

  await expect(moveBatchIntoLibraryTrash(batch, opened.root)).resolves.toEqual({
    kind: 'left',
    reason: 'It holds a manifest.json from the library’s top folder.',
  });
  expect(await readFile(path.join(batch, 'Photos', 'manifest.json'), 'utf8')).toBe(
    'Photos/manifest.json',
  );
});

test('a move stopped at the rename goes on from there the next time', async () => {
  const opened = await share(['Photos/a.jpg', 'Photos/b.jpg']);
  const batch = await shareBatch(opened, ['Photos/a.jpg']);
  // b.jpg went after the last save, so only the move's own record lists it.
  const unsaved = await PrismTrashBatch.open(opened.root, { date: DATE, top: opened.top });
  await unsaved.put(path.join(opened.top, 'Photos/b.jpg'));
  const quit = Object.assign(new Error('The app quit.'), { code: 'EINTR' });
  vi.mocked(fsNative.moveWithoutReplacing).mockRejectedValueOnce(quit);

  await expect(moveBatchIntoLibraryTrash(unsaved.dir, opened.root)).rejects.toBe(quit);
  expect(await readManifest(unsaved.dir)).toMatchObject({ movingIntoLibrary: true });
  await expect(moveBatchIntoLibraryTrash(unsaved.dir, opened.root)).resolves.toMatchObject({
    kind: 'moved',
  });
  await expect(moveBatchIntoLibraryTrash(batch, opened.root)).resolves.toMatchObject({
    kind: 'moved',
  });

  expect(await exists(opened.shareTrash)).toBe(false);
  const trash = path.join(opened.root, '.prism-trash');
  const movedUnsaved = path.join(trash, path.basename(unsaved.dir));
  expect((await readManifest(movedUnsaved)).items).toEqual([
    { at: 'b.jpg', from: path.join(opened.root, 'b.jpg') },
  ]);
  expect(Object.values(await filesIn(trash)).filter((text) => text.startsWith('Photos/'))).toEqual(
    expect.arrayContaining(['Photos/a.jpg', 'Photos/b.jpg']),
  );
});

test('a move stopped after the rename only clears what it left behind', async () => {
  const opened = await share(['Photos/a.jpg']);
  const batch = await shareBatch(opened, ['Photos/a.jpg']);
  // As a move leaves it when stopped between the rename and clearing the share's batch.
  await saveManifest(batch, { ...(await readManifest(batch)), movingIntoLibrary: true });
  const moved = path.join(opened.root, '.prism-trash', BATCH);
  await mkdir(path.dirname(moved));
  await fsNative.moveWithoutReplacing(path.join(batch, 'Photos'), moved);
  await saveManifest(moved, {
    items: [{ at: 'a.jpg', from: path.join(opened.root, 'a.jpg') }],
    top: opened.root,
    trashedAt: DATE.toISOString(),
    version: 2,
  });

  await expect(moveBatchIntoLibraryTrash(batch, opened.root)).resolves.toEqual({
    kind: 'finished',
  });
  expect(await exists(opened.shareTrash)).toBe(false);
  expect(await filesIn(moved)).toMatchObject({ 'a.jpg': 'Photos/a.jpg' });
});
