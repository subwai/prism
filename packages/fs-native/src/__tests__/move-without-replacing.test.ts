import { moveWithoutReplacing } from '@prism/fs-native';
import {
  access,
  link,
  lstat,
  mkdir,
  mkdtemp,
  readdir,
  readFile,
  readlink,
  rm,
  symlink,
  writeFile,
} from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { expect, onTestFinished, test } from 'vitest';

async function fixture() {
  const root = await mkdtemp(path.join(tmpdir(), 'prism-fs-native-'));
  onTestFinished(() => rm(root, { force: true, recursive: true }));
  return root;
}

function errorCode(error: unknown) {
  return (error as NodeJS.ErrnoException).code;
}

async function isCaseInsensitive(root: string) {
  const probe = path.join(root, 'case-probe.txt');
  await writeFile(probe, 'probe');
  const insensitive = await access(path.join(root, 'CASE-PROBE.TXT')).then(
    () => true,
    () => false,
  );
  await rm(probe);
  return insensitive;
}

test('moves a file to a free path', async () => {
  const root = await fixture();
  const source = path.join(root, 'photo.jpg');
  const target = path.join(root, 'beach.jpg');
  await writeFile(source, 'original');

  await moveWithoutReplacing(source, target);

  await expect(readFile(target, 'utf8')).resolves.toBe('original');
  await expect(lstat(source)).rejects.toThrow();
});

test('moves a folder with its contents to a free path', async () => {
  const root = await fixture();
  const source = path.join(root, 'Trips');
  const target = path.join(root, 'Holidays');
  await mkdir(path.join(source, 'Day 1'), { recursive: true });
  await writeFile(path.join(source, 'Day 1', 'beach.jpg'), 'sand');

  await moveWithoutReplacing(source, target);

  await expect(readFile(path.join(target, 'Day 1', 'beach.jpg'), 'utf8')).resolves.toBe('sand');
  await expect(lstat(source)).rejects.toThrow();
});

test('refuses to replace an existing file with EEXIST', async () => {
  const root = await fixture();
  const source = path.join(root, 'a.jpg');
  const target = path.join(root, 'b.jpg');
  await writeFile(source, 'from-a');
  await writeFile(target, 'from-b');

  await expect(moveWithoutReplacing(source, target)).rejects.toMatchObject({ code: 'EEXIST' });
  await expect(readFile(source, 'utf8')).resolves.toBe('from-a');
  await expect(readFile(target, 'utf8')).resolves.toBe('from-b');
});

test('refuses to replace an existing empty or non-empty folder with EEXIST', async () => {
  const root = await fixture();
  const source = path.join(root, 'Source');
  const emptyTarget = path.join(root, 'Empty');
  const fullTarget = path.join(root, 'Full');
  await mkdir(source);
  await writeFile(path.join(source, 'photo.jpg'), 'source');
  await mkdir(emptyTarget);
  await mkdir(fullTarget);
  await writeFile(path.join(fullTarget, 'keep.jpg'), 'keep');

  await expect(moveWithoutReplacing(source, emptyTarget)).rejects.toMatchObject({
    code: 'EEXIST',
  });
  await expect(moveWithoutReplacing(source, fullTarget)).rejects.toMatchObject({
    code: 'EEXIST',
  });
  await expect(readFile(path.join(source, 'photo.jpg'), 'utf8')).resolves.toBe('source');
  await expect(readdir(emptyTarget)).resolves.toEqual([]);
  await expect(readFile(path.join(fullTarget, 'keep.jpg'), 'utf8')).resolves.toBe('keep');
});

test('refuses cross-type replacements between files and folders with EEXIST', async () => {
  const root = await fixture();
  const file = path.join(root, 'photo.jpg');
  const folder = path.join(root, 'Trips');
  await writeFile(file, 'photo');
  await mkdir(folder);

  await expect(moveWithoutReplacing(file, folder)).rejects.toMatchObject({ code: 'EEXIST' });
  await expect(moveWithoutReplacing(folder, file)).rejects.toMatchObject({ code: 'EEXIST' });
  await expect(readFile(file, 'utf8')).resolves.toBe('photo');
  await expect(lstat(folder)).resolves.toSatisfy((info: { isDirectory: () => boolean }) =>
    info.isDirectory(),
  );
});

test.skipIf(process.platform === 'win32')(
  'moves a symlink as itself and refuses to overwrite a dangling symlink',
  async () => {
    const root = await fixture();
    const linkSource = path.join(root, 'link-a');
    const linkTarget = path.join(root, 'link-b');
    const dangling = path.join(root, 'dangling');
    const regular = path.join(root, 'photo.jpg');
    await symlink('nowhere-a', linkSource);
    await symlink('nowhere-b', dangling);
    await writeFile(regular, 'photo');

    await expect(moveWithoutReplacing(regular, dangling)).rejects.toMatchObject({
      code: 'EEXIST',
    });
    await expect(readlink(dangling)).resolves.toBe('nowhere-b');

    await moveWithoutReplacing(linkSource, linkTarget);
    await expect(readlink(linkTarget)).resolves.toBe('nowhere-a');
    await expect(lstat(linkSource)).rejects.toThrow();
  },
);

test('refuses to move a hard link onto a sibling hard link', async () => {
  const root = await fixture();
  const first = path.join(root, 'first.jpg');
  const second = path.join(root, 'second.jpg');
  await writeFile(first, 'shared');
  await link(first, second);

  await expect(moveWithoutReplacing(first, second)).rejects.toMatchObject({ code: 'EEXIST' });
  await expect(readdir(root)).resolves.toSatisfy((names: string[]) =>
    ['first.jpg', 'second.jpg'].every((name) => names.includes(name)),
  );
});

test('allows case-only renames of files and folders on a case-insensitive disk', async ({
  skip,
}) => {
  const root = await fixture();
  skip(!(await isCaseInsensitive(root)), 'The disk tells names apart by case.');

  const file = path.join(root, 'photo.jpg');
  const folder = path.join(root, 'trips');
  await writeFile(file, 'pixels');
  await mkdir(folder);
  await writeFile(path.join(folder, 'beach.jpg'), 'sand');

  await moveWithoutReplacing(file, path.join(root, 'Photo.jpg'));
  await moveWithoutReplacing(folder, path.join(root, 'Trips'));

  expect((await readdir(root)).toSorted()).toEqual(['Photo.jpg', 'Trips']);
  await expect(readFile(path.join(root, 'Photo.jpg'), 'utf8')).resolves.toBe('pixels');
  await expect(readFile(path.join(root, 'Trips', 'beach.jpg'), 'utf8')).resolves.toBe('sand');
});

test('moving an entry to its exact path succeeds when present and fails with ENOENT when missing', async () => {
  const root = await fixture();
  const file = path.join(root, 'same.jpg');
  await writeFile(file, 'kept');

  await moveWithoutReplacing(file, file);
  await expect(readFile(file, 'utf8')).resolves.toBe('kept');

  const missing = path.join(root, 'missing.jpg');
  await expect(moveWithoutReplacing(missing, missing)).rejects.toMatchObject({ code: 'ENOENT' });
  await expect(moveWithoutReplacing(missing, path.join(root, 'other.jpg'))).rejects.toMatchObject({
    code: 'ENOENT',
  });
});

test('two writers racing on the same target file never overwrite each other', async () => {
  const root = await fixture();
  const rounds = 50;

  for (let round = 0; round < rounds; round += 1) {
    const first = path.join(root, `a-${round}.jpg`);
    const second = path.join(root, `b-${round}.jpg`);
    const target = path.join(root, `target-${round}.jpg`);
    await Promise.all([writeFile(first, `a-${round}`), writeFile(second, `b-${round}`)]);

    const [firstResult, secondResult] = await Promise.allSettled([
      moveWithoutReplacing(first, target),
      moveWithoutReplacing(second, target),
    ]);

    if (firstResult.status === 'fulfilled') {
      expect(secondResult.status).toBe('rejected');
      expect(errorCode((secondResult as PromiseRejectedResult).reason)).toBe('EEXIST');
      await expect(readFile(target, 'utf8')).resolves.toBe(`a-${round}`);
      await expect(readFile(second, 'utf8')).resolves.toBe(`b-${round}`);
      await expect(lstat(first)).rejects.toThrow();
    } else {
      expect(errorCode(firstResult.reason)).toBe('EEXIST');
      expect(secondResult.status).toBe('fulfilled');
      await expect(readFile(target, 'utf8')).resolves.toBe(`b-${round}`);
      await expect(readFile(first, 'utf8')).resolves.toBe(`a-${round}`);
      await expect(lstat(second)).rejects.toThrow();
    }
  }
});

test('two writers racing on the same target folder never overwrite each other', async () => {
  const root = await fixture();
  const rounds = 40;

  for (let round = 0; round < rounds; round += 1) {
    const first = path.join(root, `dir-a-${round}`);
    const second = path.join(root, `dir-b-${round}`);
    const target = path.join(root, `dir-target-${round}`);
    await Promise.all([mkdir(first), mkdir(second)]);
    await Promise.all([
      writeFile(path.join(first, 'item.txt'), `a-${round}`),
      writeFile(path.join(second, 'item.txt'), `b-${round}`),
    ]);

    const [firstResult, secondResult] = await Promise.allSettled([
      moveWithoutReplacing(first, target),
      moveWithoutReplacing(second, target),
    ]);

    if (firstResult.status === 'fulfilled') {
      expect(secondResult.status).toBe('rejected');
      expect(errorCode((secondResult as PromiseRejectedResult).reason)).toBe('EEXIST');
      await expect(readFile(path.join(target, 'item.txt'), 'utf8')).resolves.toBe(`a-${round}`);
      await expect(readFile(path.join(second, 'item.txt'), 'utf8')).resolves.toBe(`b-${round}`);
      await expect(lstat(first)).rejects.toThrow();
    } else {
      expect(errorCode(firstResult.reason)).toBe('EEXIST');
      expect(secondResult.status).toBe('fulfilled');
      await expect(readFile(path.join(target, 'item.txt'), 'utf8')).resolves.toBe(`b-${round}`);
      await expect(readFile(path.join(first, 'item.txt'), 'utf8')).resolves.toBe(`a-${round}`);
      await expect(lstat(second)).rejects.toThrow();
    }
  }
});
