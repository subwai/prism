import { flushFolder, moveWithoutReplacing } from '@prism/fs-native';
import { mkdtemp, readdir, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { expect, onTestFinished, test } from 'vitest';

async function fixture() {
  const root = await mkdtemp(path.join(tmpdir(), 'prism-fs-native-'));
  onTestFinished(() => rm(root, { force: true, recursive: true }));
  return root;
}

test('flushes a folder a file was just moved into', async () => {
  const root = await fixture();
  await writeFile(path.join(root, 'staged'), 'bytes');
  await moveWithoutReplacing(path.join(root, 'staged'), path.join(root, 'IMG_1.jpg'));
  await expect(flushFolder(root)).resolves.toBeUndefined();
  expect(await readdir(root)).toEqual(['IMG_1.jpg']);
});

test('says when the folder is not there', async () => {
  const root = await fixture();
  await expect(flushFolder(path.join(root, 'missing'))).rejects.toMatchObject({ code: 'ENOENT' });
});
