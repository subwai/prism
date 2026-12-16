import type { ApplyContext } from '#notes/applying/apply-context';
import { type EditOutcome, NO_RECORDS, setAside } from '#notes/applying/edit-outcome';
import type { Note, NoteEdit } from '@prism/sync';

type AddFile = Extract<NoteEdit, { kind: 'add-file' }>;

/**
 * Files an added file into its folder, through the upload filer, which never files it over
 * another file or twice; see `UploadFiler`. An add whose upload hasn't arrived whole waits for it.
 */
export async function applyAdd(
  { library }: ApplyContext,
  note: Note,
  add: AddFile,
): Promise<EditOutcome> {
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
        records: NO_RECORDS,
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
