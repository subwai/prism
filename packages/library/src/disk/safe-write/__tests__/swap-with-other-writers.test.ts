import { fileIn, openJournal, tempLibrary } from '#disk/safe-write/__tests__/temp-library';
import { SafeWriter } from '#disk/safe-write/safe-writer';
import { PRISM_ASIDE } from '@prism/media';
import { readdir, readFile, rmdir, stat, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { beforeEach, expect, test, vi } from 'vitest';

// Another writer, such as a second window or a Mac over the share, gets in between two steps of a
// swap: `otherWriter.beforeMove` runs just before each of the swap's moves, by its number.

const otherWriter = vi.hoisted(() => ({
  beforeMove: (_move: number): Promise<void> => Promise.resolve(),
  moves: 0,
}));

vi.mock(import('@prism/fs-native'), async (importOriginal) => {
  const original = await importOriginal();
  return {
    ...original,
    moveWithoutReplacing: async (source: string, target: string) => {
      otherWriter.moves += 1;
      await otherWriter.beforeMove(otherWriter.moves);
      return original.moveWithoutReplacing(source, target);
    },
  };
});

beforeEach(() => {
  otherWriter.moves = 0;
});

async function photoToSwap() {
  const { root, journalFile } = await tempLibrary();
  const file = await fileIn(root, '2019/photo.jpg', 'old photo');
  const journal = openJournal(journalFile);
  const writer = new SafeWriter({ openJournal: () => Promise.resolve(journal), root });
  const { size, mtimeMs } = await stat(file);
  const swap = () =>
    writer.swapInNewFile({
      expected: { mtimeMs, size },
      file,
      writeNewFile: (newFile) => writeFile(newFile, 'new photo'),
    });
  return { file, journal, root, swap };
}

test('an aside folder another writer removes just before the move is made again', async () => {
  const { file, journal, root, swap } = await photoToSwap();
  otherWriter.beforeMove = async (move) => {
    if (move === 1) {
      await rmdir(path.join(root, PRISM_ASIDE));
    }
  };
  await expect(swap()).resolves.toMatchObject({ kind: 'swapped' });
  await expect(readFile(file, 'utf8')).resolves.toBe('new photo');
  await expect(readdir(path.dirname(file))).resolves.toEqual(['photo.jpg']);
  expect(journal.count()).toBe(0);
});

test('a name another writer takes during the swap keeps its file, and the original goes beside it', async () => {
  const { file, swap } = await photoToSwap();
  otherWriter.beforeMove = async (move) => {
    if (move === 2) {
      await writeFile(file, 'another app’s new file');
    }
  };
  await expect(swap()).rejects.toThrow('The original is now at');
  await expect(readFile(file, 'utf8')).resolves.toBe('another app’s new file');
  const beside = path.join(path.dirname(file), 'photo (restored).jpg');
  await expect(readFile(beside, 'utf8')).resolves.toBe('old photo');
});
