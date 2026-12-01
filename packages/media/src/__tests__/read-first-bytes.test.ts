import { readFirstBytes } from '#read-first-bytes';
import { mkdtemp, open, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { expect, onTestFinished, test, vi } from 'vitest';

// `open` is Node's own unless a test hands out a file of its making.
vi.mock(import('node:fs/promises'), async (importOriginal) => {
  const real = await importOriginal();
  return { ...real, open: vi.fn(real.open) };
});

async function fileOf(contents: string) {
  const root = await mkdtemp(path.join(tmpdir(), 'first-bytes-'));
  onTestFinished(() => rm(root, { force: true, recursive: true }));
  const file = path.join(root, 'photo.jpg');
  await writeFile(file, contents);
  return file;
}

test('reads the first bytes of a longer file', async () => {
  const file = await fileOf('0123456789');
  const start = await readFirstBytes(file, 4);
  expect(start.bytes.toString()).toBe('0123');
  expect(start.isWholeFile).toBe(false);
});

test('says when the bytes are the whole file', async () => {
  const file = await fileOf('0123');
  const start = await readFirstBytes(file, 8);
  expect(start.bytes.toString()).toBe('0123');
  expect(start.isWholeFile).toBe(true);
});

test('rejects with the error of a file that cannot be opened', async () => {
  const root = await mkdtemp(path.join(tmpdir(), 'first-bytes-'));
  onTestFinished(() => rm(root, { force: true, recursive: true }));
  const file = path.join(root, 'gone.jpg');
  await expect(readFirstBytes(file, 8)).rejects.toMatchObject({ code: 'ENOENT' });
});

test('returns without waiting for the file to close, and a close that fails only warns', async () => {
  const file = await fileOf('0123');
  const closing = Promise.withResolvers<null>();
  const real = await open(file, 'r');
  onTestFinished(() => real.close());
  // The file as Node opens it, but closing it waits until the test says so, and then fails.
  vi.mocked(open).mockResolvedValueOnce(
    Object.assign(Object.create(real) as typeof real, {
      close: async () => {
        await closing.promise;
        throw new Error('The share went away.');
      },
      read: real.read.bind(real),
    }),
  );
  const warnings: string[] = [];
  const onWarning = (warning: Error) => warnings.push(warning.message);
  process.on('warning', onWarning);
  onTestFinished(() => {
    process.off('warning', onWarning);
  });

  expect((await readFirstBytes(file, 8)).bytes.toString()).toBe('0123');
  closing.resolve(null);
  await expect.poll(() => warnings).toEqual([expect.stringContaining('The share went away.')]);
});
