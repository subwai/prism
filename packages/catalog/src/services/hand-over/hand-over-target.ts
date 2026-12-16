import { type CatalogDatabase, catalogDatabase, transaction } from '#database/catalog-database';
import { openIndexToWrite } from '#database/photo-index/open';
import { registerLibrary } from '#repositories/libraries';
import { type CatalogHandOverState, handOverState } from '#services/hand-over/hand-over-state';
import {
  type HandOverPageToKeep,
  keepHandOverPage,
  type KeptPage,
} from '#services/hand-over/keep-pages';
import type { DatabaseSync } from 'node:sqlite';

// A hand-over's receiver on a Mac keeps its pages on a connection of its own to the catalog
// file, beside the writers of the libraries open in windows, which wait for a page as for
// another library's write.

/** A library of a catalog file that takes a hand-over, a page at a time. */
export class HandOverTarget {
  readonly #database: DatabaseSync;
  readonly #db: CatalogDatabase;
  readonly #library: number;

  private constructor(database: DatabaseSync, library: number) {
    this.#database = database;
    this.#db = catalogDatabase(database);
    this.#library = library;
  }

  /**
   * Opens the catalog at `file`, bringing its tables up to date, to keep a hand-over into the
   * library at `root`, which it adds if the catalog has none there yet. A library's writer opens
   * the same file, and waits for a page as it waits for another library's write.
   */
  static open(file: string, root: string): HandOverTarget {
    const database = openIndexToWrite(file);
    try {
      return new HandOverTarget(database, registerLibrary(catalogDatabase(database), root));
    } catch (error) {
      database.close();
      throw error;
    }
  }

  /** How far the library's last hand-over got. */
  state(): CatalogHandOverState {
    return handOverState(this.#db, this.#library);
  }

  /** Keeps a page of the hand-over; see `keepHandOverPage`. */
  keepPage(page: HandOverPageToKeep): KeptPage {
    return transaction(this.#db, () => keepHandOverPage(this.#db, this.#library, page, Date.now()));
  }

  close(): void {
    this.#database.close();
  }
}
