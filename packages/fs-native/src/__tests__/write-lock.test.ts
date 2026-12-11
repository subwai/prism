import { FileInUseError, type LockedFile, openWithWriteLock, readFileId } from '@prism/fs-native';
import { mkdtemp, open, readFile, rm, stat, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { describe, expect, onTestFinished, test } from 'vitest';

const isWindows = process.platform === 'win32';

/** A temporary folder holding `photo.jpg`, deleted after the test. */
async function photo(contents = 'jpeg header, then pixels') {
  const root = await mkdtemp(path.join(tmpdir(), 'prism-fs-native-lock-'));
  onTestFinished(() => rm(root, { force: true, recursive: true }));
  const file = path.join(root, 'photo.jpg');
  await writeFile(file, contents);
  return file;
}

/** Up to `length` bytes of `locked` from `position`, read as through a Node `FileHandle`. */
async function readAt(locked: LockedFile, position: number, length: number) {
  const buffer = Buffer.alloc(length);
  const { bytesRead } = await locked.read(buffer, 0, length, position);
  return buffer.subarray(0, bytesRead);
}

/** Opens `file` under the lock, closing it after the test if the test didn't. */
async function lock(file: string) {
  const locked = await openWithWriteLock(file);
  onTestFinished(() => locked.close());
  return locked;
}

test('reads and writes bytes in place through the one handle', async () => {
  const file = await photo('rating=1 rest');
  const locked = await lock(file);
  await expect(readAt(locked, 7, 1)).resolves.toEqual(Buffer.from('1'));
  await locked.write(Buffer.from('x4y'), 1, 1, 7);
  await locked.sync();
  await locked.close();
  await expect(readFile(file, 'utf8')).resolves.toBe('rating=4 rest');
});

test('reads fewer bytes only where the file ends', async () => {
  const locked = await lock(await photo('short'));
  await expect(readAt(locked, 2, 100)).resolves.toEqual(Buffer.from('ort'));
  await expect(readAt(locked, 100, 10)).resolves.toEqual(Buffer.alloc(0));
});

test('gives the size, modified time and file ID that Node and readFileId give', async () => {
  const file = await photo();
  const locked = await lock(file);
  const fromHandle = await locked.stat();
  const fromNode = await stat(file);
  expect(fromHandle.size).toBe(fromNode.size);
  expect(fromHandle.mtimeMs).toBe(fromNode.mtimeMs);
  await expect(readFileId(file)).resolves.toBe(fromHandle.fileId);
  expect(fromHandle.fileId).toMatch(/^\d+$/u);
});

test('sets the modified time through the handle', async () => {
  const file = await photo();
  const locked = await lock(file);
  const later = (await locked.stat()).mtimeMs + 5000;
  await locked.setModifiedTime(later);
  await locked.close();
  // A time in milliseconds as a float holds only about a microsecond's precision.
  expect((await stat(file)).mtimeMs).toBeCloseTo(later, 3);
});

test('a missing file is refused with ENOENT', async () => {
  const file = await photo();
  await expect(openWithWriteLock(`${file}.missing`)).rejects.toMatchObject({ code: 'ENOENT' });
});

test('calls after closing are refused, and closing twice does nothing', async () => {
  const locked = await lock(await photo());
  await locked.close();
  await expect(locked.close()).resolves.toBeUndefined();
  await expect(readAt(locked, 0, 1)).rejects.toMatchObject({ code: 'EBADF' });
});

test('readFileId tells two files apart and refuses a missing one', async () => {
  const file = await photo();
  const other = path.join(path.dirname(file), 'other.jpg');
  await writeFile(other, 'x');
  expect(await readFileId(file)).not.toBe(await readFileId(other));
  await expect(readFileId(`${file}.missing`)).rejects.toMatchObject({ code: 'ENOENT' });
});

describe.runIf(isWindows)('on Windows, the lock lets others read but not write', () => {
  test('another reader can read while the lock is held', async () => {
    const file = await photo('pixels');
    await lock(file);
    await expect(readFile(file, 'utf8')).resolves.toBe('pixels');
  });

  test('another writer is refused while the lock is held', async () => {
    const file = await photo();
    await lock(file);
    await expect(open(file, 'r+')).rejects.toMatchObject({ code: 'EBUSY' });
    await expect(openWithWriteLock(file)).rejects.toBeInstanceOf(FileInUseError);
  });

  test('the lock is refused while another handle has the file open to write', async () => {
    const file = await photo();
    const writer = await open(file, 'r+');
    onTestFinished(() => writer.close());
    const refusal = openWithWriteLock(file);
    await expect(refusal).rejects.toBeInstanceOf(FileInUseError);
    await expect(refusal).rejects.toMatchObject({ code: 'EBUSY' });
  });

  test('closing the lock lets the next writer in', async () => {
    const file = await photo();
    const locked = await lock(file);
    await locked.close();
    const writer = await open(file, 'r+');
    await writer.close();
  });
});

describe.skipIf(isWindows)('on macOS and Linux, the open takes no lock', () => {
  test('a second writer can open the file, as locks there are only advisory', async () => {
    const file = await photo();
    await lock(file);
    const writer = await open(file, 'r+');
    await writer.close();
    await expect(lock(file)).resolves.toBeDefined();
  });
});
