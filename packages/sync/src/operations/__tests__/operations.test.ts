import {
  encodeOperation,
  type FileState,
  hashOperation,
  MAX_OPERATION_TEXT_LENGTH,
  OPERATION_FORMAT_VERSION,
  type OperationChange,
  type OperationEntry,
  readOperation,
} from '#operations';
import { rangesFitSizes } from '#operations/changed-ranges';
import { createHash } from 'node:crypto';
import { describe, expect, it } from 'vitest';

function fileState(sizeBytes: number): FileState {
  return { modifiedTimeMs: 1_765_000_000_123.5, sizeBytes };
}

function makeEntry(
  change: OperationChange,
  overrides: Partial<OperationEntry> = {},
): OperationEntry {
  return {
    change,
    epoch: 1,
    formatVersion: OPERATION_FORMAT_VERSION,
    primaryNumber: 1,
    recordedAtMs: 1_765_000_000_000,
    sequence: 2,
    source: 'prism',
    ...overrides,
  };
}

const ADD_FILE: OperationChange = {
  file: fileState(2_200_000),
  kind: 'add-file',
  path: '2019/Beach/IMG_0412.jpg',
};
const ADD_FOLDER: OperationChange = { kind: 'add-folder', path: '2019/Empty' };

const EVERY_KIND_OF_CHANGE: readonly OperationChange[] = [
  ADD_FILE,
  ADD_FOLDER,
  {
    after: fileState(2_200_000),
    before: fileState(2_200_000),
    changedRanges: [{ length: 12, offset: 4096 }],
    kind: 'change-file',
    path: '2019/Beach/IMG_0412.jpg',
  },
  {
    after: fileState(30_000_000),
    before: fileState(20_000_000),
    changedRanges: null,
    kind: 'change-file',
    path: '2019/Beach/clip.mov',
  },
  {
    fromPath: '2019/Beach',
    kind: 'move',
    target: { fileCount: 1200, kind: 'folder' },
    toPath: '2019/Beach Trip',
  },
  {
    kind: 'delete',
    path: '.prism-trash/2026-12-16 1/IMG_0001.jpg',
    target: { file: fileState(10), kind: 'file' },
  },
  {
    fromPath: '2019/Café.jpg',
    kind: 'trash',
    target: { file: fileState(10), kind: 'file' },
    trashPath: '.prism-trash/2026-12-16 1/2019/Café.jpg',
  },
  {
    kind: 'put-back',
    target: { fileCount: 3, kind: 'folder' },
    toPath: '2019/Old',
    trashPath: '.prism-trash/2026-12-16 1/2019/Old',
  },
];

/** The text of an entry that changes `changedRanges` of a file of 100 bytes. */
function textOfChange(changedRanges: { length: number; offset: number }[]): string {
  const [after, before] = [fileState(100), fileState(100)];
  return JSON.stringify(
    makeEntry({ after, before, changedRanges, kind: 'change-file', path: 'a.jpg' }),
  );
}

describe('operation entries', () => {
  it.each(EVERY_KIND_OF_CHANGE.map((change) => ({ change, kind: change.kind })))(
    'reads back a $kind entry as written',
    ({ change }) => {
      const entry = makeEntry(change);
      const { entryText, hash } = encodeOperation(entry);
      expect(readOperation(entryText)).toEqual({ entry, hash, kind: 'valid' });
    },
  );

  it('hashes the exact text with its own context', () => {
    const { entryText, hash } = encodeOperation(makeEntry(ADD_FILE));
    const expected = createHash('sha256').update(`prism-operation\n${entryText}`).digest('hex');
    expect(hash).toBe(`sha256:${expected}`);
    expect(hashOperation(` ${entryText}`)).not.toBe(hash);
  });

  it('stops at a format it does not know, even with fields it does not know', () => {
    const newer = JSON.stringify({ formatVersion: OPERATION_FORMAT_VERSION + 1, novel: true });
    expect(readOperation(newer)).toEqual({
      formatVersion: OPERATION_FORMAT_VERSION + 1,
      kind: 'unknown-version',
    });
  });

  it.each([
    { name: 'text that is not JSON', text: '{"formatVersion":' },
    { name: 'no format version', text: '{}' },
    {
      name: 'an unknown field',
      text: JSON.stringify({ ...makeEntry(ADD_FOLDER), note: 'x' }),
    },
    {
      name: 'an unknown kind of change',
      text: JSON.stringify(makeEntry({ kind: 'copy', path: 'a' } as unknown as OperationChange)),
    },
    {
      name: 'a path outside the library',
      text: JSON.stringify(makeEntry({ kind: 'add-folder', path: '../elsewhere' })),
    },
    {
      name: 'ranges past the end of the file',
      text: textOfChange([{ length: 10, offset: 95 }]),
    },
    {
      name: 'ranges out of file order',
      text: textOfChange([
        { length: 1, offset: 9 },
        { length: 1, offset: 3 },
      ]),
    },
    {
      name: 'an unknown source',
      text: JSON.stringify({ ...makeEntry(ADD_FOLDER), source: 'mirror' }),
    },
    { name: 'text over the length limit', text: ' '.repeat(MAX_OPERATION_TEXT_LENGTH + 1) },
  ])('refuses $name', ({ text }) => {
    expect(readOperation(text).kind).toBe('malformed');
  });

  it('refuses to write an entry that is not valid', () => {
    const entry = makeEntry({ kind: 'add-folder', path: '/absolute' });
    expect(() => encodeOperation(entry)).toThrow();
  });
});

/** Whether `ranges`, as pairs of an offset and a length, lead from one size to the other. */
const fits = (ranges: number[][], sizes: { afterBytes: number; beforeBytes: number }) =>
  rangesFitSizes(
    ranges.map(([offset = 0, length = 0]) => ({ length, offset })),
    sizes,
  );

describe('whether ranges fit the sizes', () => {
  it.each([
    { afterBytes: 100, name: 'a shorter file', ranges: [] },
    { afterBytes: 130, name: 'a longer file whose new end is named', ranges: [[110, 20]] },
  ])('takes $name', ({ afterBytes, ranges }) => {
    expect(fits(ranges, { afterBytes, beforeBytes: 110 })).toBe(true);
  });

  it.each([
    { name: 'a new end no range names', ranges: [[0, 5]] },
    { name: 'a hole past the old end', ranges: [[120, 10]] },
    {
      name: 'ranges that overlap',
      ranges: [
        [100, 20],
        [115, 15],
      ],
    },
  ])('refuses $name', ({ ranges }) => {
    expect(fits(ranges, { afterBytes: 130, beforeBytes: 110 })).toBe(false);
  });
});
