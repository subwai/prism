import type { ApplyContext } from '#notes/applying/apply-context';
import { type EditOutcome, NO_RECORDS, setAside } from '#notes/applying/edit-outcome';
import type { PendingChange } from '#operations/pending-change';
import type { Note, NoteEdit } from '@prism/sync';

type AddFile = Extract<NoteEdit, { kind: 'add-file' }>;

/**
 * Files an added file into its folder, through the upload filer, which never files it over
 * another file or twice; see `UploadFiler`. An add whose upload hasn't arrived whole waits for it.
 */
export async function applyAdd(
  context: ApplyContext,
  note: Note,
  add: AddFile,
): Promise<EditOutcome> {
  const { library } = context;
  const filing = await library.fileAdd({
    contentHash: add.contentHash,
    fileName: add.fileName,
    folderPath: add.folderPath,
    sizeBytes: add.sizeBytes,
  });
  switch (filing.kind) {
    case 'filed':
    case 'already-there': {
      return {
        kind: 'done',
        outcome: { entry: filing.entry, kind: filing.kind, path: filing.path },
        records: { ...NO_RECORDS, fileChanges: await addedFileOf(context, filing) },
      };
    }
    case 'not-uploaded': {
      return { kind: 'wait', wait: { kind: 'waiting-for-upload', opId: note.opId } };
    }
    case 'library-offline': {
      return { kind: 'wait', wait: { kind: 'library-offline' } };
    }
    case 'cannot-file-there': {
      return setAside('cannot-apply', filing.reason);
    }
    default: {
      return filing satisfies never;
    }
  }
}

/**
 * The file a filing added, for the operation log. One found already there was added by another
 * filing, unless this note's own filing was cut off after the move: then it is logged now, which
 * a mirror that has it already takes as the same file.
 */
async function addedFileOf(
  { library, wasInterrupted }: ApplyContext,
  filing: { kind: 'already-there' | 'filed'; path: string },
): Promise<PendingChange[]> {
  if (filing.kind === 'already-there' && !wasInterrupted) {
    return [];
  }
  const found = await library.look(filing.path);
  if (found?.kind !== 'file') {
    return [];
  }
  const file = { modifiedTimeMs: found.modifiedTimeMs, sizeBytes: found.sizeBytes };
  return [{ file, kind: 'file-added', path: filing.path }];
}
