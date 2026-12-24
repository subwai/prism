import { checkMassChange, countMassChangeFiles, MASS_CHANGE_FILE_LIMIT } from '#mirroring';
import type { FileState, OperationChange, OperationEntry } from '#operations';
import { describe, expect, it } from 'vitest';

const FILE: FileState = { modifiedTimeMs: 1, sizeBytes: 10 };

function entryOf(
  change: OperationChange,
  source: OperationEntry['source'] = 'prism',
): Pick<OperationEntry, 'change' | 'source'> {
  return { change, source };
}

const deleteFolder = (fileCount: number) =>
  entryOf({ kind: 'delete', path: 'a', target: { fileCount, kind: 'folder' } });
const outsideChange = entryOf(
  { after: FILE, before: FILE, changedRanges: null, kind: 'change-file', path: 'a.jpg' },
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
