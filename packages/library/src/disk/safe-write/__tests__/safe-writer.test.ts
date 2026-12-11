import { readFileState } from '#disk/safe-write/file-state';
import type { ChangePlan, OpenedFile } from '#disk/safe-write/in-place-change';
import type { ApplyJournal } from '#disk/safe-write/journal/apply-journal';
import { SafeWriter, type SafeWriterOptions } from '#disk/safe-write/safe-writer';
import { fileIn, openJournal, tempLibrary } from './temp-library.ts';
import { open as openFile, readFile, stat, writeFile } from 'node:fs/promises';
import { describe, expect, onTestFinished, test, vi } from 'vitest';

const isWindows = process.platform === 'win32';

/** A library holding `2019/photo.jpg`, and a writer for it with `options`. */
async function photoAndWriter(options: Partial<SafeWriterOptions> = {}) {
  const { root, journalFile } = await tempLibrary();
  const file = await fileIn(root, '2019/photo.jpg', 'rating=1 rest of the photo');
  const journal = openJournal(journalFile);
  const writer = new SafeWriter({
    busyRetries: { attempts: 3, delayMs: 10 },
    openJournal: () => Promise.resolve(journal),
    root,
    ...options,
  });
  return { file, journal, root, writer };
}

/** A plan that changes the rating's one byte from `from` to `to`, reading nothing. */
function ratingByte(from: string, to: string) {
  return (_opened: OpenedFile): Promise<ChangePlan> =>
    Promise.resolve({
      changes: [{ after: Buffer.from(to), before: Buffer.from(from), position: 7 }],
      kind: 'in-place',
    });
}

/** The photo `file` as a caller sees it before asking for a write. */
async function expectedOf(file: string) {
  const { size, mtimeMs } = await stat(file);
  return { mtimeMs, size };
}

test('a change in place writes only its bytes, moves the time forward, and leaves no record', async () => {
  const { file, journal, writer } = await photoAndWriter();
  const before = await readFileState(file);
  const written = await writer.changeInPlace({
    expected: await expectedOf(file),
    file,
    planChanges: ratingByte('1', '4'),
  });
  expect(written).toMatchObject({ changedRanges: [{ length: 1, position: 7 }], kind: 'written' });
  await expect(readFile(file, 'utf8')).resolves.toBe('rating=4 rest of the photo');
  const after = await readFileState(file);
  expect(after.fileId).toBe(before.fileId);
  expect(after.mtimeMs).toBeGreaterThan(before.mtimeMs);
  expect(journal.count()).toBe(0);
});

test('a plan reads the file through the locked handle', async () => {
  const { file, writer } = await photoAndWriter();
  const written = await writer.changeInPlace({
    expected: await expectedOf(file),
    file,
    planChanges: async ({ file: opened, size }) => {
      const bytes = Buffer.alloc(size);
      await opened.read(bytes, 0, size, 0);
      const position = bytes.indexOf('1');
      return {
        changes: [{ after: Buffer.from('5'), before: Buffer.from('1'), position }],
        kind: 'in-place',
      };
    },
  });
  expect(written.kind).toBe('written');
  await expect(readFile(file, 'utf8')).resolves.toBe('rating=5 rest of the photo');
});

test('a change whose bytes moved since they were planned is refused, and nothing is written', async () => {
  const { file, journal, writer } = await photoAndWriter();
  const refused = await writer.changeInPlace({
    expected: await expectedOf(file),
    file,
    planChanges: ratingByte('3', '4'),
  });
  expect(refused).toMatchObject({ kind: 'file-changed' });
  await expect(readFile(file, 'utf8')).resolves.toBe('rating=1 rest of the photo');
  expect(journal.count()).toBe(0);
});

test('a file written since the caller saw it is refused before it is planned', async () => {
  const { file, writer } = await photoAndWriter();
  const expected = await expectedOf(file);
  await writeFile(file, 'rating=2 another app’s edit');
  let isPlanned = false;
  const refused = await writer.changeInPlace({
    expected,
    file,
    planChanges: (opened) => {
      isPlanned = true;
      return ratingByte('2', '4')(opened);
    },
  });
  expect(refused).toMatchObject({ kind: 'file-changed' });
  expect(isPlanned).toBe(false);
});

test('a change that can’t be made in place says so, and writes nothing', async () => {
  const { file, writer } = await photoAndWriter();
  const result = await writer.changeInPlace({
    expected: await expectedOf(file),
    file,
    planChanges: () => Promise.resolve({ kind: 'not-in-place', reason: 'No room.' }),
  });
  expect(result).toEqual({ kind: 'needs-new-file', reason: 'No room.' });
});

test('a new copy is refused while the disk has too little room for it, and nothing changes', async () => {
  const { file, journal, writer } = await photoAndWriter({
    minimumFreeBytes: Number.MAX_SAFE_INTEGER,
  });
  const result = await writer.swapInNewFile({
    expected: await expectedOf(file),
    file,
    writeNewFile: (newFile) => writeFile(newFile, 'new'),
  });
  expect(result).toMatchObject({ kind: 'low-on-space' });
  await expect(readFile(file, 'utf8')).resolves.toBe('rating=1 rest of the photo');
  expect(journal.count()).toBe(0);
});

test('a change in place needs no room, so a full disk doesn’t stop it', async () => {
  const { file, writer } = await photoAndWriter({ minimumFreeBytes: Number.MAX_SAFE_INTEGER });
  const result = await writer.changeInPlace({
    expected: await expectedOf(file),
    file,
    planChanges: ratingByte('1', '4'),
  });
  expect(result.kind).toBe('written');
});

test('the journal is opened once, at the first write, and asked for again if it failed', async () => {
  const { root, journalFile } = await tempLibrary();
  const file = await fileIn(root, '2019/photo.jpg', 'rating=1 rest');
  const journal = openJournal(journalFile);
  const openIt = vi
    .fn<() => Promise<ApplyJournal>>()
    .mockRejectedValueOnce(new Error('The share is away.'))
    .mockResolvedValue(journal);
  const writer = new SafeWriter({ openJournal: openIt, root });
  expect(openIt).not.toHaveBeenCalled();
  const rate = async (from: string, to: string) =>
    writer.changeInPlace({
      expected: await expectedOf(file),
      file,
      planChanges: ratingByte(from, to),
    });
  await expect(rate('1', '4')).rejects.toThrow('away');
  await expect(rate('1', '4')).resolves.toMatchObject({ kind: 'written' });
  await expect(rate('4', '5')).resolves.toMatchObject({ kind: 'written' });
  expect(openIt).toHaveBeenCalledTimes(2);
});

test('writes take turns at the writer’s pace', async () => {
  const { root, journalFile } = await tempLibrary();
  const files = await Promise.all(
    ['a', 'b', 'c'].map((name) => fileIn(root, `2019/${name}.jpg`, 'rating=1 rest')),
  );
  const journal = openJournal(journalFile);
  const writer = new SafeWriter({
    openJournal: () => Promise.resolve(journal),
    root,
    writesPerSecond: 5,
  });
  const start = performance.now();
  await Promise.all(
    files.map(async (file) =>
      writer.changeInPlace({
        expected: await expectedOf(file),
        file,
        planChanges: ratingByte('1', '4'),
      }),
    ),
  );
  // Three writes at five a second start 200 ms apart, so the last starts 400 ms after the first.
  expect(performance.now() - start).toBeGreaterThanOrEqual(390);
});

describe.runIf(isWindows)('on Windows, a write waits for another writer', () => {
  test('a write that collides with another writer’s handle goes through once it closes', async () => {
    const { file, writer } = await photoAndWriter({ busyRetries: { attempts: 10, delayMs: 50 } });
    const expected = await expectedOf(file);
    const otherWriter = await openFile(file, 'r+');
    setTimeout(() => {
      otherWriter.close().catch(() => null);
    }, 120);
    const written = await writer.changeInPlace({
      expected,
      file,
      planChanges: ratingByte('1', '4'),
    });
    expect(written.kind).toBe('written');
  });

  test('a writer that holds the file throughout is reported busy, and nothing is written', async () => {
    const { file, journal, writer } = await photoAndWriter();
    const expected = await expectedOf(file);
    const otherWriter = await openFile(file, 'r+');
    onTestFinished(() => otherWriter.close());
    const result = await writer.changeInPlace({
      expected,
      file,
      planChanges: ratingByte('1', '4'),
    });
    expect(result).toEqual({ kind: 'busy' });
    expect(journal.count()).toBe(0);
  });
});
