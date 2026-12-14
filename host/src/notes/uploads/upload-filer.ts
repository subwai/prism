import type { HostDatabase } from '#database/open';
import { findDuplicate, type LibraryFile } from '#notes/uploads/duplicate-check';
import type { FileHashCache } from '#notes/uploads/file-hash-cache';
import { makeFolders } from '#notes/uploads/make-folders';
import { moveUnderFreeName } from '#notes/uploads/move-under-free-name';
import { finishUnfinishedFilings } from '#notes/uploads/unfinished-filings';
import type { UploadStaging } from '#notes/uploads/upload-staging';
import { deleteUnfinishedFiling, insertUnfinishedFiling } from '#repositories/unfinished-filings';
import { flushFolder, readFileId } from '@prism/fs-native';
import { errorMessage, joinEntryId, OneAfterAnother, SteadyPace } from '@prism/shared';
import { fileOfEntry } from '@prism/shared/entry-files';
import type { FiledAdd, UploadName } from '@prism/sync';

// Files a complete upload into the library, as an add note asks: once, and never over another
// file. The steps:
//
// 1. Finish any filing a crash left halfway; see `unfinished-filings.ts`. Then find the upload,
//    complete and checked, in the staging folder.
// 2. Look for the same file in the library; see `duplicate-check.ts`. If it is there, the upload
//    is dropped and the device told where the file already is.
// 3. Make the add's folder if the library lacks it, record the move, and move the upload in under
//    its own name or a free one like it. Staging is on the library's disk, so the move is a
//    rename.
// 4. Flush the folder, so a power cut can't undo the move, and keep the file's hash.
// 5. Write the new file into the catalog, forget the record, and answer with where the catalog
//    holds it, so the device drops its own copy only once the file is safely in the library and
//    its catalog shows it.
//
// Adds are filed one at a time, so two of the same file can't both miss each other, and at a
// steady pace, so a thousand added at once never crowd out what people browse.

/** The parts of the library the filer works with; Prism Host's library runtime provides them. */
export interface FilingLibrary {
  /** The library's root folder. */
  readonly root: string;
  /** Whether the library's folder can be reached now. */
  checkOnline: () => Promise<boolean>;
  /** The catalog's files of exactly `sizeBytes`, read a page at a time. */
  filesOfSize: (sizeBytes: number) => AsyncIterable<LibraryFile>;
  /**
   * Writes the entries `ids`, just made on disk, into the catalog, in order, and resolves with
   * the catalog's change point once it holds them.
   */
  addToCatalog: (ids: string[]) => Promise<FiledAdd['change']>;
  /** The catalog's change point now. */
  currentChange: () => Promise<FiledAdd['change']>;
  /** The catalog's entry at `id`, or `null` if it holds none. */
  entryAt: (id: string) => LibraryFile | null;
}

/** What an add note asks the filer to file: an upload, and where it goes. */
export interface AddToFile extends UploadName {
  /** The folder's entry ID, `.` for the library's own folder. */
  folderPath: string;
  fileName: string;
}

/** How filing an add went; see each kind and `FiledAdd`. */
export type FilingResult =
  | FiledAdd
  | {
      /** No complete upload of the file is staged; the device must send it first. */
      kind: 'not-uploaded';
    }
  | {
      /** The library's folder can't be reached now; try again once it can. */
      kind: 'library-offline';
    }
  | {
      /** The add names a place the file can't go, such as inside a file; see `reason`. */
      kind: 'cannot-file-there';
      reason: string;
    };

/** What `UploadFiler` needs; `filingsPerSecond` has a default. */
export interface UploadFilerOptions {
  /** The host's own database, where each move is recorded until the catalog holds its file. */
  db: HostDatabase;
  library: FilingLibrary;
  staging: UploadStaging;
  hashCache: FileHashCache;
  /** How many adds may be filed each second. */
  filingsPerSecond?: number;
}

/**
 * 10 filings a second. One with no duplicate takes about six disk operations (list the folder,
 * make it if need be, move, flush, look at the file for its hash, and the catalog's look), so
 * 10 a second is about half of one spinning disk, and a thousand photos added at once are filed
 * in under two minutes.
 */
const FILINGS_PER_SECOND = 10;

/** Files complete uploads into the library; see the top of this file. */
export class UploadFiler {
  readonly #db: HostDatabase;
  readonly #library: FilingLibrary;
  readonly #staging: UploadStaging;
  readonly #hashCache: FileHashCache;
  readonly #oneAtATime = new OneAfterAnother();
  readonly #pace: SteadyPace;

  constructor({
    db,
    library,
    staging,
    hashCache,
    filingsPerSecond = FILINGS_PER_SECOND,
  }: UploadFilerOptions) {
    this.#db = db;
    this.#library = library;
    this.#staging = staging;
    this.#hashCache = hashCache;
    this.#pace = new SteadyPace(filingsPerSecond);
  }

  /** Files `add`'s upload into its folder, unless the library holds the same file already. */
  file(add: AddToFile): Promise<FilingResult> {
    return this.#oneAtATime.run(async () => {
      await this.#pace.waitForTurn();
      return this.#file(add);
    });
  }

  async #file(add: AddToFile): Promise<FilingResult> {
    if (!(await this.#library.checkOnline())) {
      return { kind: 'library-offline' };
    }
    await finishUnfinishedFilings({ db: this.#db, library: this.#library });
    const stagedFile = await this.#staging.verifiedFile(add);
    if (stagedFile === null) {
      return { kind: 'not-uploaded' };
    }
    const duplicate = await findDuplicate({
      hashCache: this.#hashCache,
      root: this.#library.root,
      sameSizeFiles: this.#library.filesOfSize(add.sizeBytes),
      stagedFile,
      upload: add,
    });
    if (duplicate) {
      await this.#staging.discard(add);
      const change = await this.#library.currentChange();
      return { change, entry: duplicate.entry, kind: 'already-there', path: duplicate.id };
    }
    return this.#moveIntoLibrary(add, stagedFile);
  }

  async #moveIntoLibrary(add: AddToFile, stagedFile: string): Promise<FilingResult> {
    const { root } = this.#library;
    const refusal = refusalOfPlace(root, add);
    if (refusal) {
      return refusal;
    }
    const folders = await makeFolders(root, add.folderPath);
    if (folders.kind === 'not-a-folder') {
      return { kind: 'cannot-file-there', reason: `“${folders.id}” is not a folder.` };
    }
    const folder = fileOfEntry(root, add.folderPath);
    const fileId = await readFileId(stagedFile);
    insertUnfinishedFiling(this.#db, { fileId, folderPath: add.folderPath });
    const name = await moveUnderFreeName({ desiredName: add.fileName, file: stagedFile, folder });
    await flushFolder(folder);
    const id = joinEntryId(add.folderPath, name);
    await this.#hashCache.remember(fileOfEntry(root, id), add.contentHash);
    const change = await this.#library.addToCatalog([...folders.newFolderIds, id]);
    deleteUnfinishedFiling(this.#db, fileId);
    const entry = this.#library.entryAt(id);
    if (!entry) {
      throw new Error(`The catalog didn't take in “${id}” after it was filed.`);
    }
    return { change, entry: entry.entry, kind: 'filed', path: id };
  }
}

/**
 * Why the add's folder and name can't be a file on this system, such as a name holding `\` on
 * Windows, or `null` if they can.
 */
function refusalOfPlace(root: string, add: AddToFile): FilingResult | null {
  try {
    fileOfEntry(root, joinEntryId(add.folderPath, add.fileName));
    return null;
  } catch (error) {
    return { kind: 'cannot-file-there', reason: errorMessage(error) };
  }
}
