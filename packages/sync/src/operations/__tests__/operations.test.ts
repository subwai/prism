import {
  encodeOperation,
  type HashedFileState,
  hashOperation,
  MAX_OPERATION_TEXT_LENGTH,
  OPERATION_FORMAT_VERSION,
  type OperationChange,
  type OperationEntry,
  readOperation,
} from '#operations';
import { createHash } from 'node:crypto';
import { describe, expect, it } from 'vitest';

function fileState(sizeBytes: number, fill = 'a'): HashedFileState {
  return {
    contentHash: `sha256-4mib-blocks:${fill.repeat(64)}`,
    modifiedTimeMs: 1_765_000_000_123.5,
    sizeBytes,
  };
}

const PREVIOUS_HASH = `sha256:${'b'.repeat(64)}`;

function makeEntry(
  change: OperationChange,
  overrides: Partial<OperationEntry> = {},
): OperationEntry {
  return {
    change,
    epoch: 1,
    formatVersion: OPERATION_FORMAT_VERSION,
    previousHash: PREVIOUS_HASH,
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
    after: fileState(2_200_000, 'c'),
    before: fileState(2_200_000),
    kind: 'change-file',
    patch: {
      ranges: [{ hash: `sha256:${'d'.repeat(64)}`, length: 12, offset: 4096 }],
      sizeAfterBytes: 2_200_000,
      sizeBeforeBytes: 2_200_000,
    },
    path: '2019/Beach/IMG_0412.jpg',
  },
  {
    after: fileState(30_000_000, 'c'),
    before: fileState(20_000_000),
    kind: 'change-file',
    patch: null,
    path: '2019/Beach/clip.mov',
  },
  // A file the primary never read whole before it changed: only its size and time are known.
  {
    after: fileState(30_000_000, 'c'),
    before: { ...fileState(30_000_000), contentHash: null },
    kind: 'change-file',
    patch: null,
    path: '2019/Beach/old.mov',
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

/** An add whose content hash is a plain SHA-256 rather than one of block hashes. */
const PLAIN_HASH_ADD: OperationChange = {
  file: { ...fileState(1), contentHash: `sha256:${'a'.repeat(64)}` },
  kind: 'add-file',
  path: 'a.jpg',
};

/** An add with no content hash, which a mirror couldn't check the bytes it pulls against. */
const UNHASHED_ADD = {
  ...ADD_FILE,
  file: { ...fileState(1), contentHash: null },
} as unknown as OperationChange;

/** A change whose patch cuts the file to 90 bytes, while the change says it stays 100. */
const MISFITTING_PATCH: OperationChange = {
  after: fileState(100),
  before: fileState(100),
  kind: 'change-file',
  patch: { ranges: [], sizeAfterBytes: 90, sizeBeforeBytes: 100 },
  path: 'a.jpg',
};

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

  it('lets only the first entry have no previous hash', () => {
    const first = makeEntry(ADD_FOLDER, { previousHash: null, sequence: 1 });
    expect(readOperation(encodeOperation(first).entryText).kind).toBe('valid');

    const firstWithLink = JSON.stringify({ ...first, previousHash: PREVIOUS_HASH });
    expect(readOperation(firstWithLink).kind).toBe('malformed');
    const laterWithoutLink = JSON.stringify({ ...first, sequence: 2 });
    expect(readOperation(laterWithoutLink).kind).toBe('malformed');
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
    { name: 'a plain SHA-256 as a content hash', text: JSON.stringify(makeEntry(PLAIN_HASH_ADD)) },
    { name: 'an added file with no content hash', text: JSON.stringify(makeEntry(UNHASHED_ADD)) },
    {
      name: 'a patch for other sizes than the change',
      text: JSON.stringify(makeEntry(MISFITTING_PATCH)),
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
