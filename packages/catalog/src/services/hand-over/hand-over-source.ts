import { type CatalogDatabase, catalogDatabase } from '#database/catalog-database';
import { STANDALONE_ROOT } from '#database/connections';
import { openDatabase } from '#database/open-database';
import { firstLibrary, libraryAt } from '#repositories/libraries';
import {
  countLeftToHandOver,
  type HandOverExportPage,
  readHandOverPage,
} from '#services/hand-over/export-pages';
import type { DatabaseSync } from 'node:sqlite';

// A hand-over's sender on a Mac reads on a connection of its own to the catalog file, never on
// the connections a window reads through, so the window's reads never wait for a page.

/** The library at `root` in the catalog `db`; a host's standalone catalog holds only one. */
function libraryOf(db: CatalogDatabase, root: string): number | undefined {
  return libraryAt(db, root) ?? (root === STANDALONE_ROOT ? firstLibrary(db) : undefined);
}

/** A library of a catalog file, read a page at a time to hand over. */
export class HandOverSource {
  readonly #database: DatabaseSync;
  readonly #db: CatalogDatabase;
  readonly #library: number;

  private constructor(database: DatabaseSync, library: number) {
    this.#database = database;
    this.#db = catalogDatabase(database);
    this.#library = library;
  }

  /**
   * Opens the library at `root` in the catalog at `file` to read only, or returns `null` if the
   * catalog holds no such library. `root` is `STANDALONE_ROOT` for a host connection's catalog.
   */
  static open(file: string, root: string): HandOverSource | null {
    const database = openDatabase(file, { cache: 'standard', kind: 'read' });
    const library = libraryOf(catalogDatabase(database), root);
    if (library === undefined) {
      database.close();
      return null;
    }
    return new HandOverSource(database, library);
  }

  /** The next page to hand over; see `readHandOverPage`. */
  readPage(options: { resumeFrom: string; limit: number }): HandOverExportPage {
    return readHandOverPage(this.#db, this.#library, options);
  }

  /** How many files are left to hand over after `resumeFrom`; `''` counts them all. */
  countLeft(resumeFrom: string): number {
    return countLeftToHandOver(this.#db, this.#library, resumeFrom);
  }

  close(): void {
    this.#database.close();
  }
}
