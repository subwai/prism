import {
  type AppliedLogPoint,
  checkMassChange,
  checkNextOperation,
  countMassChangeFiles,
  type LogPoint,
  MASS_CHANGE_FILE_LIMIT,
} from '#mirroring';
import type { HashedFileState, OperationChange, OperationEntry } from '#operations';
import { describe, expect, it } from 'vitest';

const HASH_37 = `sha256:${'3'.repeat(64)}`;
const HASH_40 = `sha256:${'4'.repeat(64)}`;
const OTHER_HASH = `sha256:${'f'.repeat(64)}`;
const LAST: AppliedLogPoint = { epoch: 1, hash: HASH_40, sequence: 40 };

/**
 * Checks an entry pulled after the mirror's last one, `LAST` unless given. `epochStart` is
 * where the entry's epoch began, as its primary record says.
 */
function check(options: {
  entry: [epoch: number, sequence: number, previousHash: string | null];
  epochStart?: LogPoint | null;
  lastApplied?: AppliedLogPoint | null;
}) {
  const [epoch, sequence, previousHash] = options.entry;
  return checkNextOperation({
    entry: { epoch, previousHash, sequence },
    entryEpochStartsAfter: options.epochStart ?? null,
    lastApplied: options.lastApplied === undefined ? LAST : options.lastApplied,
  });
}

describe('checking the next operation', () => {
  it('applies the entry that links to the last one', () => {
    expect(check({ entry: [1, 41, HASH_40] })).toEqual({ kind: 'next' });
  });

  it('starts an empty log at entry 1', () => {
    expect(check({ entry: [1, 1, null], lastApplied: null })).toEqual({ kind: 'next' });
    expect(check({ entry: [1, 3, OTHER_HASH], lastApplied: null })).toEqual({
      kind: 'waiting-for-earlier',
      missingFrom: 1,
    });
  });

  it('drops an entry it applied before', () => {
    expect(check({ entry: [1, 40, OTHER_HASH] })).toEqual({ kind: 'already-applied' });
  });

  it('waits for missing entries rather than skipping them', () => {
    expect(check({ entry: [1, 43, OTHER_HASH] })).toEqual({
      kind: 'waiting-for-earlier',
      missingFrom: 41,
    });
  });

  it('stops at an entry that names a different entry before it', () => {
    expect(check({ entry: [1, 41, OTHER_HASH] })).toEqual({ kind: 'broken-chain' });
  });

  it('refuses entries from an epoch that has ended', () => {
    const lastApplied = { ...LAST, epoch: 2 };
    expect(check({ entry: [1, 41, HASH_40], lastApplied })).toEqual({ kind: 'older-epoch' });
  });
});

describe('checking an entry of a later epoch', () => {
  const startsAtLast: LogPoint = { hash: HASH_40, sequence: 40 };

  it('follows a new epoch that starts where the mirror is', () => {
    expect(check({ entry: [2, 41, HASH_40], epochStart: startsAtLast })).toEqual({
      kind: 'next',
    });
  });

  it('reports the usual fork: the next number, from an epoch that began earlier', () => {
    // The mirror applied epoch 1 up to 40; a mirror promoted at 37 began epoch 2 there, and
    // this mirror is sent epoch 2's entry 41, the first after its own last one.
    const epochStart = { hash: HASH_37, sequence: 37 };
    expect(check({ entry: [2, 41, OTHER_HASH], epochStart })).toEqual({
      forkedAfterSequence: 37,
      kind: 'forked',
    });
  });

  it('reports a fork when the new epoch began an empty log', () => {
    expect(check({ entry: [2, 1, null], epochStart: null })).toEqual({
      forkedAfterSequence: 0,
      kind: 'forked',
    });
  });

  it('pulls the old epoch’s entries first when the new one began later', () => {
    const epochStart = { hash: OTHER_HASH, sequence: 45 };
    expect(check({ entry: [2, 46, OTHER_HASH], epochStart })).toEqual({
      kind: 'waiting-for-earlier',
      missingFrom: 41,
    });
  });

  it('stops when the epoch began at the mirror’s number but on another entry', () => {
    const epochStart = { hash: OTHER_HASH, sequence: 40 };
    expect(check({ entry: [2, 41, OTHER_HASH], epochStart })).toEqual({ kind: 'broken-chain' });
  });

  it('stops at an entry numbered before its own epoch’s start', () => {
    expect(check({ entry: [2, 40, HASH_37], epochStart: startsAtLast })).toEqual({
      kind: 'broken-chain',
    });
  });

  it('waits for missing entries of the new epoch', () => {
    expect(check({ entry: [2, 43, OTHER_HASH], epochStart: startsAtLast })).toEqual({
      kind: 'waiting-for-earlier',
      missingFrom: 41,
    });
  });
});

const FILE: HashedFileState = {
  contentHash: `sha256-4mib-blocks:${'a'.repeat(64)}`,
  modifiedTimeMs: 1,
  sizeBytes: 10,
};

function entryOf(
  change: OperationChange,
  source: OperationEntry['source'] = 'prism',
): Pick<OperationEntry, 'change' | 'source'> {
  return { change, source };
}

const deleteFolder = (fileCount: number) =>
  entryOf({ kind: 'delete', path: 'a', target: { fileCount, kind: 'folder' } });
const outsideChange = entryOf(
  { after: FILE, before: FILE, kind: 'change-file', patch: null, path: 'a.jpg' },
  'outside',
);
const NOTHING_RECENT = { deletedFiles: 0, rewrittenFiles: 0 };

describe('the mass-change pause', () => {
  it('counts deleted files and outside rewrites only', () => {
    expect(countMassChangeFiles(deleteFolder(12))).toEqual({ deletedFiles: 12, rewrittenFiles: 0 });
    expect(
      countMassChangeFiles(
        entryOf({ kind: 'delete', path: 'a', target: { file: FILE, kind: 'file' } }),
      ),
    ).toEqual({ deletedFiles: 1, rewrittenFiles: 0 });
    expect(countMassChangeFiles(outsideChange)).toEqual({ deletedFiles: 0, rewrittenFiles: 1 });

    const prismChange = { ...outsideChange, source: 'prism' as const };
    const trash = entryOf({
      fromPath: 'a',
      kind: 'trash',
      target: { fileCount: 9000, kind: 'folder' },
      trashPath: '.prism-trash/1/a',
    });
    const move = entryOf({
      fromPath: 'a',
      kind: 'move',
      target: { fileCount: 9000, kind: 'folder' },
      toPath: 'b',
    });
    for (const entry of [prismChange, trash, move]) {
      expect(countMassChangeFiles(entry)).toEqual(NOTHING_RECENT);
    }
  });

  it('lets a run of up to the limit through', () => {
    const recentCounts = { deletedFiles: MASS_CHANGE_FILE_LIMIT - 1, rewrittenFiles: 0 };
    expect(checkMassChange({ entry: deleteFolder(1), recentCounts })).toEqual({
      kind: 'go-ahead',
    });
  });

  it('pauses before the delete that passes the limit', () => {
    const recentCounts = { deletedFiles: MASS_CHANGE_FILE_LIMIT, rewrittenFiles: 0 };
    expect(checkMassChange({ entry: deleteFolder(1), recentCounts })).toEqual({
      fileCount: MASS_CHANGE_FILE_LIMIT + 1,
      kind: 'pause',
      reason: 'mass-delete',
    });
  });

  it('pauses before one folder delete larger than the limit', () => {
    expect(checkMassChange({ entry: deleteFolder(600), recentCounts: NOTHING_RECENT })).toEqual({
      fileCount: 600,
      kind: 'pause',
      reason: 'mass-delete',
    });
  });

  it('pauses before the outside rewrite that passes the limit', () => {
    const recentCounts = { deletedFiles: 0, rewrittenFiles: MASS_CHANGE_FILE_LIMIT };
    expect(checkMassChange({ entry: outsideChange, recentCounts })).toEqual({
      fileCount: MASS_CHANGE_FILE_LIMIT + 1,
      kind: 'pause',
      reason: 'mass-rewrite',
    });
  });

  it('never pauses an entry that loses nothing, whatever came before', () => {
    const recentCounts = { deletedFiles: 5000, rewrittenFiles: 5000 };
    const add = entryOf({ file: FILE, kind: 'add-file', path: 'new.jpg' });
    expect(checkMassChange({ entry: add, recentCounts })).toEqual({ kind: 'go-ahead' });
  });
});
