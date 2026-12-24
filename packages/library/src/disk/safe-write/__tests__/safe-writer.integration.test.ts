import type { ChangePlan, OpenedFile } from '#disk/safe-write/in-place-change';
import { SafeWriter, type SafeWriterOptions } from '#disk/safe-write/safe-writer';
import { fileIn, tempLibrary } from './temp-library.ts';
import { open as openFile, stat } from 'node:fs/promises';
import { describe, expect, onTestFinished, test } from 'vitest';

const isWindows = process.platform === 'win32';

async function photoAndWriter(options: Partial<SafeWriterOptions> = {}) {
  const { root } = await tempLibrary();
  const file = await fileIn(root, '2019/photo.jpg', 'rating=1 rest of the photo');
  const writer = new SafeWriter({
    busyRetries: { attempts: 3, delayMs: 10 },
    ...options,
  });
  return { file, root, writer };
}

function ratingByte(from: string, to: string) {
  return (_opened: OpenedFile): Promise<ChangePlan> =>
    Promise.resolve({
      changes: [{ after: Buffer.from(to), before: Buffer.from(from), position: 7 }],
      kind: 'in-place',
    });
}

async function expectedOf(file: string) {
  const { size, mtimeMs } = await stat(file);
  return { mtimeMs, size };
}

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
    const { file, writer } = await photoAndWriter();
    const expected = await expectedOf(file);
    const otherWriter = await openFile(file, 'r+');
    onTestFinished(() => otherWriter.close());
    const result = await writer.changeInPlace({
      expected,
      file,
      planChanges: ratingByte('1', '4'),
    });
    expect(result).toEqual({ kind: 'busy' });
  });
});
