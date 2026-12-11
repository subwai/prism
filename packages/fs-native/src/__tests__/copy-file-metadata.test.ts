import { copyFileMetadata } from '@prism/fs-native';
import { execFileSync, spawnSync } from 'node:child_process';
import { mkdtemp, readFile, rm, stat, utimes, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { expect, onTestFinished, test } from 'vitest';

async function fixture() {
  const root = await mkdtemp(path.join(tmpdir(), 'prism-fs-native-'));
  onTestFinished(() => rm(root, { force: true, recursive: true }));
  return root;
}

/** Each system's name for the extra data a file carries, as the app that tags it writes it. */
const EXTRA_DATA_NAMES: Partial<Record<NodeJS.Platform, string>> = {
  // Finder's tags.
  darwin: 'com.apple.metadata:_kMDItemUserTags',
  // `setfattr` is in the `attr` package, which a Linux runner may not have.
  linux: 'user.prism.test',
  // A named stream, the kind in which a Mac's SMB client keeps Finder's tags on a Windows share.
  win32: 'prism.test',
};

const isLinuxWithoutSetfattr =
  process.platform === 'linux' && spawnSync('setfattr', ['--version']).status !== 0;

/** Gives `file` the extra data `value` under its system's name for it. */
async function writeExtraData(file: string, value: string) {
  const name = EXTRA_DATA_NAMES[process.platform] ?? '';
  switch (process.platform) {
    case 'darwin': {
      execFileSync('xattr', ['-w', name, value, file]);
      return;
    }
    case 'win32': {
      await writeFile(`${file}:${name}`, value);
      return;
    }
    default: {
      execFileSync('setfattr', ['-n', name, '-v', value, file]);
    }
  }
}

/** The extra data of `file` under its system's name for it. */
function readExtraData(file: string): Promise<string> {
  const name = EXTRA_DATA_NAMES[process.platform] ?? '';
  switch (process.platform) {
    case 'darwin': {
      return Promise.resolve(execFileSync('xattr', ['-p', name, file]).toString().trim());
    }
    case 'win32': {
      return readFile(`${file}:${name}`, 'utf8');
    }
    default: {
      return Promise.resolve(
        execFileSync('getfattr', ['--only-values', '-n', name, file]).toString(),
      );
    }
  }
}

test.skipIf(isLinuxWithoutSetfattr)(
  'a new file takes the old one’s extra data, such as Finder’s tags',
  async () => {
    const root = await fixture();
    const old = path.join(root, 'photo.jpg');
    const replacement = path.join(root, '.prism-new');
    await writeFile(old, 'old photo');
    await writeExtraData(old, 'Red');
    await writeFile(replacement, 'new photo');
    await copyFileMetadata(old, replacement);
    await expect(readExtraData(replacement)).resolves.toBe('Red');
    // Only its metadata: the contents stay the new file's own.
    await expect(readFile(replacement, 'utf8')).resolves.toBe('new photo');
  },
);

// Linux has no call that sets a file's creation time.
test.skipIf(process.platform === 'linux')(
  'a new file takes the old one’s creation time, and keeps its own modified time',
  async () => {
    const root = await fixture();
    const old = path.join(root, 'photo.jpg');
    const replacement = path.join(root, '.prism-new');
    await writeFile(old, 'old photo');
    // On a Mac, a modified time before the creation time moves the creation time back too.
    const longAgo = new Date('2019-05-01T10:00:00Z');
    await utimes(old, longAgo, longAgo);
    await new Promise((resolve) => {
      setTimeout(resolve, 20);
    });
    await writeFile(replacement, 'new photo');
    const { mtimeMs } = await stat(replacement);
    await copyFileMetadata(old, replacement);
    const copied = await stat(replacement);
    expect(copied.birthtimeMs).toBe((await stat(old)).birthtimeMs);
    expect(copied.mtimeMs).toBe(mtimeMs);
  },
);

test('a file with no extra data gives none, and a missing one fails with its code', async () => {
  const root = await fixture();
  const old = path.join(root, 'photo.jpg');
  const replacement = path.join(root, '.prism-new');
  await writeFile(old, 'old photo');
  await writeFile(replacement, 'new photo');
  await expect(copyFileMetadata(old, replacement)).resolves.toBeUndefined();
  await expect(copyFileMetadata(path.join(root, 'gone.jpg'), replacement)).rejects.toMatchObject({
    code: 'ENOENT',
  });
});
