# @prism/catalog

The catalog: what Prism knows of each library, kept in SQLite so the window never waits for the
disk. How it fits into the app is in [docs/architecture.md](../../docs/architecture.md#catalog).

## Layers

`src/` holds four folders, one per layer, plus `index.ts` (the package's exports) and
`__tests__/` (shared test fixtures).

| Folder          | What it is for                                                                       |
| --------------- | ------------------------------------------------------------------------------------ |
| `database/`     | Opening the two database files, and bringing their tables up to date.                |
| `repositories/` | The SQL: one file per table, and `queries/` for pieces that belong to no one table.  |
| `services/`     | What the app does with the catalog, one folder per feature, built from repositories. |
| `threads/`      | The threads the catalog runs on, and how the photo worker calls them.                |

`database/` has a folder per database file, each with its `schema.ts`, its `migrations/` and its
`open.ts`, which says what the file is called and what happens to a damaged one:

| Database                          | It is               | If the file is damaged                           |
| --------------------------------- | ------------------- | ------------------------------------------------ |
| `photo-index/` (`photo-index.db`) | a cache of the disk | thrown away and built again                      |
| `ratings/` (`ratings.db`)         | the only copy       | kept, and ratings live in memory for the session |

A host connection uses a standalone per-host catalog file with the same photo-index schema and
migrations, storing library-relative paths and embedded folder ratings inside that single file so
swapping a snapshot is atomic and touches no other library. If a host catalog carries migrations
newer than the running build knows, it opens read-only and signals that an update is required
rather than falling back to memory. Prism Host also runs the catalog without a views thread, since
it has no window.

## Host sync concepts

- **Change numbers:** Every write that actually adds or changes a synced row stamps it with the
  catalog's next monotonic change number. Launch checks and weekly full reads that find unchanged
  files or folders stamp nothing, so clients never re-download rows that did not change.
- **Tombstones (`removed_rows`):** When a synced entry, folder, tag, folder rating or indexed-folder
  mark is deleted, a trigger records a small tombstone row with its change number and deletion time.
  Tombstones are kept for 90 days so a device offline for weeks can still catch up incrementally.
  When older tombstones are pruned, the catalog records the highest pruned change number so any
  client behind that point knows it missed deletions and must take a fresh snapshot.
- **Catalog `epoch`:** A random ID identifying the catalog's timeline. Whenever a catalog is
  rebuilt, restored or rolled back, its epoch rotates. A client whose saved epoch differs from the
  host's knows its change numbers may no longer line up and takes a fresh snapshot.
- **Snapshots (`services/snapshots/`):** A compact copy of the catalog built with SQLite's
  `VACUUM INTO` (which copies a consistent snapshot without blocking readers) and streamed through
  zstd compression. On restore, a client decompresses to a temporary file beside the target catalog,
  checks integrity, migrations and epoch, migrates an older snapshot upward if needed, and renames
  it atomically into place.
- **Catch-up and APFS copy-on-write clone swap (`services/catch-up/`):** Clients pull host changes
  in 4,096-row pages through each table's change-number index, writing rows with the host's own IDs
  while suppressing local folder and tombstone triggers so tiles are not recomputed per row. The
  tree listing is rebuilt once at the end and view rebuilds wait until catch-up finishes. On macOS
  APFS (and Linux copy-on-write filesystems), cloning the catalog file before applying changes takes
  about a millisecond because the filesystem shares unchanged disk blocks until modified. Applying
  the 4,096-row batches to that private clone with no readers open and swapping it into place keeps
  SQLite's WAL (write-ahead log) from growing huge and prevents reader stalls. On filesystems
  without copy-on-write clones, catch-up falls back to 4,096-row transactions with WAL checkpoints
  between batches and a final truncate checkpoint. Past about 10% structural changes (not counting
  details-only updates such as EXIF or site counts), catch-up recommends a fresh snapshot instead.

## Rules

- **Only `database/` opens connections**, through `openSqlite` from `@prism/shared/sqlite`, which
  the thumbnail index uses too. Everything else takes the connection it is given.
- **A repository function is one query.** It takes the connection and what it asks about, and
  nothing else. A query that reads a large table names its index (`INDEXED BY`), and a
  query-plan test checks that SQLite uses it.
- **Services combine repositories** and read as steps in the app's own words. They hold no SQL.
- **General mechanisms**, such as a queue or a cache, live in a module of their own, named for
  the mechanism, and services use them.
- **Code and database names stay in sync.** Tables, columns and indexes are named as the code
  names the same things (`entries`, `entry`, `entries_parent`), so renaming one in the code means
  a migration that renames it in the database, made by drizzle-kit as below. SQLite rebuilds an
  index to rename it, so time a rename on a copy of a large catalog. Drizzle-kit drops and makes
  the indexes after renaming the table, but SQLite refuses to rename a table that a partial
  index's condition names, so move the index drops before the renames.
- **No layer suffix in file names.** The folder names the layer: `repositories/folders.ts`, not
  `folders-repository.ts`.

## Where new code goes

| New…                          | Goes in                                                                           |
| ----------------------------- | --------------------------------------------------------------------------------- |
| table                         | `database/<database>/schema.ts`, then a migration, then `repositories/<table>.ts` |
| query                         | the repository file of the table it reads                                         |
| SQL piece used by many tables | `repositories/queries/`                                                           |
| feature                       | a folder in `services/`                                                           |
| migration                     | made by drizzle-kit, below; never edit one that has shipped                       |

To make a migration after changing a schema, run from this folder:

| Database    | Command                                                                                            |
| ----------- | -------------------------------------------------------------------------------------------------- |
| photo index | `pnpm turbo db:generate`                                                                           |
| ratings     | `pnpm turbo db:generate-ratings`                                                                   |
| check both  | `pnpm exec drizzle-kit check` and `pnpm exec drizzle-kit check --config drizzle-ratings.config.ts` |

A migration's folder name and SQL are recorded in users' catalogs, so they never change once
shipped. See [docs/development.md](../../docs/development.md#querying-the-photo-index) for more.
