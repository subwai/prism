import { copyWithReplacements, type Replacement } from '#file-replacements';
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
