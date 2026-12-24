import { readTags, writeTags } from '#index';
import { fileOf } from '../../__tests__/files.ts';
import { pngOf } from './png-files.ts';
import { execFile } from 'node:child_process';
import { stat, utimes } from 'node:fs/promises';
import { promisify } from 'node:util';
import { expect, test } from 'vitest';

const run = promisify(execFile);

/** Where a Mac keeps Finder's tags. */
const FINDER_TAGS = 'com.apple.metadata:_kMDItemUserTags';

test.runIf(process.platform === 'darwin')(
  'a photo’s Finder tags and creation date are on the photo that replaces it',
  async () => {
    const photo = await fileOf('photo.png', pngOf([]));
    await run('/usr/bin/xattr', ['-w', FINDER_TAGS, 'Red', photo]);
    // A Mac moves the creation date back to a modified time before it.
    const created = new Date('2020-01-01T00:00:00Z');
    await utimes(photo, created, created);
    const before = await stat(photo);
    await writeTags(photo, { keywords: ['beach'] });
    const after = await stat(photo);
    expect(after.ino).not.toBe(before.ino);
    expect(after.birthtime).toEqual(created);
    const { stdout } = await run('/usr/bin/xattr', ['-p', FINDER_TAGS, photo]);
    expect(stdout.trim()).toBe('Red');
    await expect(readTags(photo)).resolves.toMatchObject({ keywords: ['beach'] });
  },
);
