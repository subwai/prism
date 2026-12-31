import {
  isIgnored,
  LIBRARY_ID_FILE,
  listable,
  mediaKind,
  mediaType,
  PRISM_MIRROR,
  PRISM_UPLOADS,
  systemRendersVideo,
} from '#kinds';
import { mkdir, mkdtemp, readdir, rm, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { expect, onTestFinished, test } from 'vitest';

test('lists each name once, even when the system lists it again', async () => {
  const root = await mkdtemp(path.join(tmpdir(), 'photo-contents-'));
  onTestFinished(() => rm(root, { force: true, recursive: true }));
  await mkdir(path.join(root, 'Trips'));
  await writeFile(path.join(root, 'photo.jpg'), '');
  await writeFile(path.join(root, '.DS_Store'), '');
  await writeFile(path.join(root, LIBRARY_ID_FILE), '{}');
  await mkdir(path.join(root, PRISM_UPLOADS));
  await mkdir(path.join(root, PRISM_MIRROR));
  await symlink(root, path.join(root, 'loop'), 'dir');
  const contents = await readdir(root, { withFileTypes: true });
  // A network share after its connection comes back.
  const repeated = [...contents, ...contents, ...contents];
  expect(
    listable(repeated)
      .map((dirent) => dirent.name)
      .toSorted(),
  ).toEqual(['Trips', 'photo.jpg']);
  expect(isIgnored(LIBRARY_ID_FILE)).toBe(true);
});

test('knows each file type the library shows by its extension, whatever its case', () => {
  expect(
    ['IMG_1.JPG', 'scan.tiff', 'IMG_2.CR3', 'clip.MOV', 'clip.webm', 'notes.txt'].map((file) =>
      mediaKind(file),
    ),
  ).toEqual(['image', 'image', 'image', 'video', 'video', null]);
  expect(
    ['IMG_1.JPG', 'clip.mov', 'thumb.webp', 'notes.txt'].map((file) => mediaType(file)),
  ).toEqual(['image/jpeg', 'video/quicktime', 'image/webp', 'application/octet-stream']);
  expect(['clip.mp4', 'clip.webm', 'photo.jpg'].map((file) => systemRendersVideo(file))).toEqual([
    true,
    false,
    false,
  ]);
});
