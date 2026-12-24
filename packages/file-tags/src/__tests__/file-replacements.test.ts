import { copyWithReplacements, movedPositionOf, type Replacement } from '#file-replacements';
import { MemoryFile } from './files.ts';
import { expect, test } from 'vitest';

async function copyOf(text: string, replacements: Replacement[], size = text.length) {
  const target = new MemoryFile(Buffer.alloc(0));
  await copyWithReplacements({
    replacements,
    size,
    source: new MemoryFile(Buffer.from(text)),
    target,
  });
  return target.bytes.toString();
}

const replacement = (position: number, length: number, text: string): Replacement => ({
  bytes: Buffer.from(text),
  length,
  position,
});

test('a copy differs only where bytes are replaced, inserted or taken out', async () => {
  await expect(copyOf('abcdef', [])).resolves.toBe('abcdef');
  await expect(
    copyOf('abcdef', [replacement(6, 0, '!'), replacement(1, 1, 'BBB'), replacement(3, 2, '')]),
  ).resolves.toBe('aBBBcf!');
  await expect(copyOf('abcdef', [replacement(0, 0, '>'), replacement(0, 2, '-')])).resolves.toBe(
    '>-cdef',
  );
});

test('a file longer than one read is copied whole', async () => {
  const long = 'x'.repeat(1024 * 1024 + 3);
  await expect(copyOf(long, [replacement(1024 * 1024, 1, 'y')])).resolves.toBe(
    `${'x'.repeat(1024 * 1024)}yxx`,
  );
});

test('changes that overlap or run past the end are refused', async () => {
  await expect(copyOf('abc', [replacement(0, 2, ''), replacement(1, 1, '')])).rejects.toThrow(
    'overlap',
  );
  await expect(copyOf('abc', [replacement(2, 2, '')])).rejects.toThrow('past its end');
});

test('a file cut short while it is copied is refused', async () => {
  await expect(copyOf('abc', [], 5)).rejects.toThrow('became shorter');
});

test('a run of bytes moves by what is put in and taken out before it', () => {
  const run = { length: 2, position: 4 };
  expect(movedPositionOf(run, [])).toBe(4);
  expect(movedPositionOf(run, [replacement(0, 1, 'abc'), replacement(4, 0, 'd')])).toBe(7);
  expect(movedPositionOf(run, [replacement(1, 3, ''), replacement(6, 1, 'abc')])).toBe(1);
  // Bytes replaced by as many others leave it where it is.
  expect(movedPositionOf(run, [replacement(3, 2, 'ab')])).toBe(4);
});

test('a run of bytes that a longer or shorter replacement cuts into is refused', () => {
  for (const change of [replacement(5, 0, 'a'), replacement(3, 2, 'a'), replacement(5, 3, '')]) {
    expect(() => movedPositionOf({ length: 2, position: 4 }, [change])).toThrow('runs across');
  }
});
