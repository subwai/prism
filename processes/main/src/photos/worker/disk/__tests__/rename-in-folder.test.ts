import { renameInFolder } from '#photos/worker/disk/rename-in-folder';
import { access, lstat, mkdir, mkdtemp, readdir, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { expect, onTestFinished, test } from 'vitest';

async function folder() {
  const root = await mkdtemp(path.join(tmpdir(), 'prism-rename-in-folder-'));
  onTestFinished(() => rm(root, { force: true, recursive: true }));
  return root;
}

test('refuses to replace an existing file or empty folder', async () => {
  const root = await folder();
  const source = path.join(root, 'a.jpg');
  const takenFile = path.join(root, 'taken.jpg');
  const sourceDir = path.join(root, 'Trips');
  const emptyDir = path.join(root, 'Empty');
  await writeFile(source, 'from-a');
  await writeFile(takenFile, 'keep-file');
  await mkdir(sourceDir);
  await writeFile(path.join(sourceDir, 'photo.jpg'), 'from-trips');
  await mkdir(emptyDir);

  await expect(renameInFolder(source, 'taken.jpg')).rejects.toThrow(
    'The name “taken.jpg” is already taken. Choose a different name.',
  );
  await expect(renameInFolder(sourceDir, 'Empty')).rejects.toThrow(
    'The name “Empty” is already taken. Choose a different name.',
  );

  await expect(readFile(source, 'utf8')).resolves.toBe('from-a');
  await expect(readFile(takenFile, 'utf8')).resolves.toBe('keep-file');
  await expect(readFile(path.join(sourceDir, 'photo.jpg'), 'utf8')).resolves.toBe('from-trips');
  await expect(readdir(emptyDir)).resolves.toEqual([]);
});

test('allows a case-only rename on a case-insensitive disk', async ({ skip }) => {
  const root = await folder();
  const source = path.join(root, 'photo.jpg');
  await writeFile(source, 'pixels');
  const caseSensitive = await access(path.join(root, 'PHOTO.JPG')).then(
    () => false,
    () => true,
  );
  skip(caseSensitive, 'The disk tells names apart by case.');

  await renameInFolder(source, 'Photo.jpg');

  await expect(readdir(root)).resolves.toEqual(['Photo.jpg']);
  await expect(readFile(path.join(root, 'Photo.jpg'), 'utf8')).resolves.toBe('pixels');
});

test('two concurrent renames racing on the same target never overwrite each other', async () => {
  const root = await folder();
  for (let round = 0; round < 30; round += 1) {
    const first = path.join(root, `a-${round}.jpg`);
    const second = path.join(root, `b-${round}.jpg`);
    const targetName = `winner-${round}.jpg`;
    const target = path.join(root, targetName);
    await Promise.all([writeFile(first, `a-${round}`), writeFile(second, `b-${round}`)]);

    const [firstResult, secondResult] = await Promise.allSettled([
      renameInFolder(first, targetName),
      renameInFolder(second, targetName),
    ]);

    if (firstResult.status === 'fulfilled') {
      expect(secondResult.status).toBe('rejected');
      expect((secondResult as PromiseRejectedResult).reason).toEqual(
        new Error(`The name “${targetName}” is already taken. Choose a different name.`),
      );
      await expect(readFile(target, 'utf8')).resolves.toBe(`a-${round}`);
      await expect(readFile(second, 'utf8')).resolves.toBe(`b-${round}`);
      await expect(lstat(first)).rejects.toThrow();
    } else {
      expect(firstResult.reason).toEqual(
        new Error(`The name “${targetName}” is already taken. Choose a different name.`),
      );
      expect(secondResult.status).toBe('fulfilled');
      await expect(readFile(target, 'utf8')).resolves.toBe(`b-${round}`);
      await expect(readFile(first, 'utf8')).resolves.toBe(`a-${round}`);
      await expect(lstat(second)).rejects.toThrow();
    }
  }
});
