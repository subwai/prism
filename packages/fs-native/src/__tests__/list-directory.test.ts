import { type DirectoryEntry, listDirectory } from '@prism/fs-native';
import { execFile } from 'node:child_process';
import { lstat, mkdir, mkdtemp, rm, symlink, utimes, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { promisify } from 'node:util';
import { expect, onTestFinished, test } from 'vitest';

const execFileAsync = promisify(execFile);

async function fixture() {
  const root = await mkdtemp(path.join(tmpdir(), 'prism-fs-native-list-'));
  onTestFinished(() => rm(root, { force: true, recursive: true }));
  return root;
}

function byName(entries: DirectoryEntry[]) {
  return new Map(entries.map((entry) => [entry.name, entry]));
}

function entryOf(map: Map<string, DirectoryEntry>, name: string) {
  const entry = map.get(name);
  if (!entry) {
    throw new Error(`Expected directory entry ${name}`);
  }
  return entry;
}

test('lists an empty directory without . or ..', async () => {
  const root = await fixture();
  await expect(listDirectory(root)).resolves.toEqual([]);
});

test('lists files and folders with exact sizes, mtimes, and file IDs', async () => {
  const root = await fixture();
  const emptyFile = path.join(root, 'empty.jpg');
  const sizedFile = path.join(root, 'photo.jpg');
  const folder = path.join(root, 'Trips');
  const nestedFile = path.join(folder, 'nested.jpg');

  const payload = Buffer.alloc(4321, 0xab);
  await writeFile(emptyFile, Buffer.alloc(0));
  await writeFile(sizedFile, payload);
  await mkdir(folder);
  await writeFile(nestedFile, 'inside-subfolder');

  // Set a known modified timestamp so mtimeMs verification is deterministic.
  const targetMtime = new Date('2024-06-15T12:34:56.000Z');
  await utimes(sizedFile, targetMtime, targetMtime);

  const entries = await listDirectory(root);
  expect(entries.map((entry) => entry.name).toSorted()).toEqual([
    'Trips',
    'empty.jpg',
    'photo.jpg',
  ]);

  const map = byName(entries);

  const emptyEntry = entryOf(map, 'empty.jpg');
  expect(emptyEntry.kind).toBe('file');
  expect(emptyEntry.size).toBe(0);
  expect(emptyEntry.fileId).toMatch(/^\d+$/u);

  const photoEntry = entryOf(map, 'photo.jpg');
  const photoStat = await lstat(sizedFile, { bigint: true });
  expect(photoEntry.kind).toBe('file');
  expect(photoEntry.size).toBe(payload.length);
  expect(Math.abs(photoEntry.mtimeMs - targetMtime.getTime())).toBeLessThan(10);
  expect(photoEntry.fileId).toBe(photoStat.ino.toString());

  const folderEntry = entryOf(map, 'Trips');
  const folderStat = await lstat(folder, { bigint: true });
  expect(folderEntry.kind).toBe('directory');
  expect(folderEntry.size).toBe(0);
  expect(folderEntry.mtimeMs).toBeGreaterThan(0);
  expect(folderEntry.fileId).toBe(folderStat.ino.toString());
});

test('lists Unicode filenames without mangling', async () => {
  const root = await fixture();
  const names = ['café-2024.jpg', '写真.png', 'sun 🌅 beach.heic', 'Übung (1).mov'];
  await Promise.all(names.map((name) => writeFile(path.join(root, name), name)));

  const entries = await listDirectory(root);
  // Compare using NFC normalization because macOS HFS+ decomposes filenames to NFD while APFS keeps bytes.
  const listed = entries.map((entry) => entry.name.normalize('NFC')).toSorted();
  const expected = names.map((name) => name.normalize('NFC')).toSorted();
  expect(listed).toEqual(expected);
  for (const entry of entries) {
    expect(entry.kind).toBe('file');
    expect(entry.size).toBeGreaterThan(0);
  }
});

test.skipIf(process.platform === 'win32')(
  'lists symlinks and dangling symlinks without following them',
  async () => {
    const root = await fixture();
    const target = path.join(root, 'real.jpg');
    const linkToFile = path.join(root, 'link-to-file.jpg');
    const dangling = path.join(root, 'dangling-link');
    await writeFile(target, 'pixels');
    await symlink(target, linkToFile);
    await symlink('does-not-exist', dangling);

    const map = byName(await listDirectory(root));

    const linkEntry = entryOf(map, 'link-to-file.jpg');
    const linkStat = await lstat(linkToFile, { bigint: true });
    expect(linkEntry.kind).toBe('symlink');
    expect(linkEntry.size).toBe(0);
    expect(linkEntry.fileId).toBe(linkStat.ino.toString());

    const danglingEntry = entryOf(map, 'dangling-link');
    const danglingStat = await lstat(dangling, { bigint: true });
    expect(danglingEntry.kind).toBe('symlink');
    expect(danglingEntry.size).toBe(0);
    expect(danglingEntry.fileId).toBe(danglingStat.ino.toString());
  },
);

test.runIf(process.platform === 'win32')(
  'lists directory junctions as symlinks on Windows',
  async () => {
    const root = await fixture();
    const target = path.join(root, 'target-folder');
    const junction = path.join(root, 'folder-junction');
    await mkdir(target);
    await symlink(target, junction, 'junction');

    const map = byName(await listDirectory(root));
    expect(entryOf(map, 'target-folder').kind).toBe('directory');
    expect(entryOf(map, 'folder-junction').kind).toBe('symlink');
    expect(entryOf(map, 'folder-junction').size).toBe(0);
  },
);

test.skipIf(process.platform === 'win32')('lists a named pipe as kind other', async () => {
  const root = await fixture();
  const pipe = path.join(root, 'events.fifo');
  await execFileAsync('mkfifo', [pipe]);

  const map = byName(await listDirectory(root));
  const entry = entryOf(map, 'events.fifo');
  expect(entry.kind).toBe('other');
  expect(entry.size).toBe(0);
  expect(entry.fileId).toMatch(/^\d+$/u);
});

test('lists large folders spanning multiple kernel batches', async () => {
  const root = await fixture();
  // 800 entries with ~40-char names exceed a single 64 KiB Windows directory-info buffer.
  const count = 800;
  const expectedNames: string[] = [];
  for (let index = 0; index < count; index += 1) {
    expectedNames.push(`IMG_${String(index).padStart(4, '0')}_batch_check_entry.jpg`);
  }
  await Promise.all(expectedNames.map((name) => writeFile(path.join(root, name), 'x')));

  const entries = await listDirectory(root);
  expect(entries).toHaveLength(count);
  expect(entries.map((entry) => entry.name).toSorted()).toEqual(expectedNames);
  expect(entries.every((entry) => entry.kind === 'file' && entry.size === 1)).toBe(true);
});

test('rejects with ENOENT for a missing path and ENOTDIR for a regular file', async () => {
  const root = await fixture();
  const missing = path.join(root, 'does-not-exist');
  const file = path.join(root, 'regular.jpg');
  await writeFile(file, 'not a folder');

  await expect(listDirectory(missing)).rejects.toMatchObject({ code: 'ENOENT' });
  await expect(listDirectory(file)).rejects.toMatchObject({ code: 'ENOTDIR' });
});
