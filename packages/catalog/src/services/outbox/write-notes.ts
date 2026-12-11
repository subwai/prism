import { type CatalogDatabase, transaction } from '#database/catalog-database';
import { insertAdd } from '#repositories/outbox/adds';
import { readDeviceNumbering, saveDeviceNumbering } from '#repositories/outbox/device';
import {
  foldersHoldingChangedFolders,
  insertNoteEntries,
  type NoteEntry,
} from '#repositories/outbox/note-entries';
import { insertNote, type OutboxNote } from '#repositories/outbox/notes';
import { KIND_CODES } from '#repositories/queries/codes';
import {
  folderPathOfLibraryPath,
  type IdSeparator,
  placeOfLibraryPath,
} from '#repositories/queries/library-paths';
import type { PhotoEntry } from '@prism/shared';
import {
  CLOCK_START,
  createOpId,
  type DeviceIdentity,
  nextLocalTime,
  type Note,
  NOTE_FORMAT_VERSION,
  type NoteEdit,
  signNote,
} from '@prism/sync';

/** The device that makes and signs notes, with its paired key. */
export interface NoteSigner extends Pick<DeviceIdentity, 'privateKeyPem' | 'publicKeyDer'> {
  deviceId: string;
}

/** An edit a note records; an added file goes through `addFile` instead. */
export type OutboxEdit = Exclude<NoteEdit, { kind: 'add-file' }>;

/** A file added on this Mac, to go into a folder of the library. */
export interface AddedFile {
  /** The library-relative path of the folder it goes into, with `/` between names; `.` for the top. */
  folderPath: string;
  fileName: string;
  kind: Exclude<PhotoEntry['kind'], 'directory'>;
  sizeBytes: number;
  modifiedMs: number;
  /** A hash of the whole file, naming its algorithm, such as `sha256:<hex>`. */
  contentHash: string;
  /** Where the file waits on this Mac until the primary host has filed it. */
  localPath: string;
}

/** What `edit` changes of each entry, for reads to lay over a catalog using `separator`. */
function entriesChangedBy(edit: OutboxEdit, separator: IdSeparator): NoteEntry[] {
  const placeOfPath = (libraryPath: string) => placeOfLibraryPath(libraryPath, separator);
  switch (edit.kind) {
    case 'rate-file': {
      return [{ ...placeOfPath(edit.file.path), kind: 'rating', rating: edit.rating }];
    }
    case 'rate-folder': {
      // The library's own folder has no row the window shows, so its rating needs no overlay.
      return edit.folder.path === '.'
        ? []
        : [{ ...placeOfPath(edit.folder.path), kind: 'rating', rating: edit.rating }];
    }
    case 'rename-file': {
      return [{ ...placeOfPath(edit.file.path), kind: 'name', newName: edit.newName }];
    }
    case 'rename-folder': {
      return [{ ...placeOfPath(edit.folder.path), kind: 'name', newName: edit.newName }];
    }
    case 'trash': {
      return edit.plannedEntries.map(({ path }) => ({ ...placeOfPath(path), kind: 'trash' }));
    }
    case 'change-keyword': {
      // Nothing in the app edits keywords yet, so views lay none over the catalog.
      return [];
    }
    default: {
      return edit satisfies never;
    }
  }
}

/**
 * Makes the device's next note of `edit`, numbered and timed after its last, signs it and stores
 * it. Run inside the transaction that stores what the note changes, so a sequence number is
 * never taken without its note: the primary applies a device's notes only in an unbroken run.
 */
function storeNextNote(
  db: CatalogDatabase,
  { signer, edit, nowMs }: { signer: NoteSigner; edit: NoteEdit; nowMs: number },
): OutboxNote {
  const numbering = readDeviceNumbering(db) ?? {
    clock: CLOCK_START,
    deviceId: signer.deviceId,
    lastSequence: 0,
  };
  if (numbering.deviceId !== signer.deviceId) {
    throw new Error(`This outbox holds the notes of device ${numbering.deviceId}.`);
  }
  const note: Note = {
    clock: nextLocalTime(numbering.clock, nowMs),
    deviceId: signer.deviceId,
    edit,
    formatVersion: NOTE_FORMAT_VERSION,
    opId: createOpId(),
    sequence: numbering.lastSequence + 1,
  };
  const stored = {
    opId: note.opId,
    sequence: note.sequence,
    signedNote: signNote({ identity: signer, note }),
  };
  insertNote(db, stored);
  saveDeviceNumbering(db, { ...numbering, clock: note.clock, lastSequence: note.sequence });
  return stored;
}

/** A note just stored, and the folders whose subfolders it changes, for the tree to read again. */
export interface AddedNote {
  note: OutboxNote;
  treeFolders: string[];
}

/** Where an outbox write goes: the library's catalog, which joins names with `separator`. */
interface OutboxCatalog {
  db: CatalogDatabase;
  library: number;
  separator: IdSeparator;
}

/** Stores a note of `edit`, signed by `signer`, with what it changes for reads to show. */
export function addNote(
  { db, library, separator }: OutboxCatalog,
  { signer, edit, nowMs }: { signer: NoteSigner; edit: OutboxEdit; nowMs: number },
): AddedNote {
  return transaction(db, () => {
    const note = storeNextNote(db, { edit, nowMs, signer });
    const changes = entriesChangedBy(edit, separator);
    insertNoteEntries(db, { changes, library, sequence: note.sequence });
    return { note, treeFolders: foldersHoldingChangedFolders(db, note.sequence) };
  });
}

/**
 * Stores the note of a file added on this Mac, signed by `signer`, and the add itself, which reads
 * show where the file will go until the catalog holds it.
 */
export function addFile(
  { db, separator }: OutboxCatalog,
  { signer, file, nowMs }: { signer: NoteSigner; file: AddedFile; nowMs: number },
): OutboxNote {
  const edit: NoteEdit = {
    contentHash: file.contentHash,
    fileName: file.fileName,
    folderPath: file.folderPath,
    kind: 'add-file',
    sizeBytes: file.sizeBytes,
  };
  return transaction(db, () => {
    const stored = storeNextNote(db, { edit, nowMs, signer });
    insertAdd(db, {
      contentHash: file.contentHash,
      folderPath: folderPathOfLibraryPath(file.folderPath, separator),
      kind: KIND_CODES[file.kind],
      localPath: file.localPath,
      modifiedMs: file.modifiedMs,
      name: file.fileName,
      opId: stored.opId,
      size: file.sizeBytes,
    });
    return stored;
  });
}
