import { Share, type ShareState } from '#disk/share/share';
import { fileInfoOf } from '#info/file-info';
import { folder } from '#library/__tests__/launches';
import { PhotoLibrary } from '#library/library';
import { closeExifTool } from '@prism/media';
import { copyFile, writeFile } from 'node:fs/promises';
import { createRequire } from 'node:module';
import path from 'node:path';
import { afterAll, expect, onTestFinished, test } from 'vitest';

afterAll(() => closeExifTool());

const require = createRequire(import.meta.url);

/** A library holding `small.jpg` and `notes.txt`, whose share is as `share.state` says. */
async function openLibrary() {
  const root = await folder('file-info-');
  await copyFile(require.resolve('@prism/test-media/small.jpg'), path.join(root, 'small.jpg'));
  await writeFile(path.join(root, 'notes.txt'), 'notes');
  const share = { state: 'online' as ShareState };
  const library = PhotoLibrary.open(root, {
    share: new Share(() => Promise.resolve({ state: share.state })),
  });
  onTestFinished(() => library.close());
  return { library, share };
}

test("a photo's info is read from its file, grouped by where each field is", async () => {
  const { library } = await openLibrary();
  const groups = await fileInfoOf(library, 'small.jpg');
  expect(groups.find((group) => group.name === 'File')?.fields).toContainEqual({
    name: 'MIME Type',
    value: 'image/jpeg',
  });
});

test('only photos and videos inside the library have their info read', async () => {
  const { library } = await openLibrary();
  await expect(fileInfoOf(library, 'notes.txt')).rejects.toThrow(/not a supported/u);
  await expect(fileInfoOf(library, '../outside.jpg')).rejects.toThrow();
});

test('while the share is offline, reading info fails at once and says so', async () => {
  const { library, share } = await openLibrary();
  share.state = 'offline';
  await library.share.check();
  await expect(fileInfoOf(library, 'small.jpg')).rejects.toThrow(/offline/u);
});
