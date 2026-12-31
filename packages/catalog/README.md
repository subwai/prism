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
| `outbox/` (beside a host catalog) | the only copy       | kept, and the catalog does not open              |

A host connection uses a standalone per-host catalog file with the same photo-index schema and
migrations, storing library-relative paths and embedded folder ratings inside that single file so
swapping a snapshot is atomic and touches no other library. If a host catalog carries migrations
newer than the running build knows, it opens read-only and signals that an update is required
rather than falling back to memory. Prism Host also runs the catalog without a views thread, since
it has no window; to check a Trash note it plans the note's scope once on the writer's thread
instead, so clients' reads never wait behind it. That costs what the scope holds: 20 ms for a
folder of 361 entries, 15 s for a whole library of 1.89M, during which writes wait.

A client's host catalog has an outbox beside it, a file of its own that snapshot swaps and catch-up
never touch. Every connection of the catalog attaches it, so one query reads the two together.

## The outbox

- **What it holds:** this Mac's edits made through a host connection that the host's catalog
  doesn't hold yet: each as a signed `@prism/sync` note with the device's gap-free sequence number,
  plus a row for each entry a note changes (so reads never parse a note's JSON), the files added
  here that wait to be filed, and the device's numbering and hybrid clock. Notes are numbered,
  timed and signed in the same transaction that stores them, so a sequence number is never taken
  without its note.
- **The overlay:** reads lay the outbox over the catalog, so an edit or an add shows at once and
  across restarts: on the rows and entries the window reads, in views' orders, filters and search,
  in the tree and in Trash plans. Nothing patches a list: an outbox write is reported like any
  other write, and views and the tree read again through the overlay. The views' thread reads the
  outbox's changes once a generation, as it reads scopes' orders. Pending adds take negative entry
  numbers in views' orders, below every catalog entry's, and are placed where they will go by a
  binary search of the order. A rename keeps the entry's ID until the catalog catches up.
- **Settled:** a note or add stops showing once the primary host has confirmed it, naming the
  epoch and change number of its catalog that hold it, and this catalog has caught up to that point
  (see `repositories/queries/settled.ts`). Settled notes are removed as the catalog opens and after
  each catch-up; settled adds are removed when the host worker asks, as it may still need their
  files. An add also stops showing as soon as the catalog lists a file with its folder, name and
  size, as catch-up can bring the host's row before the host's answer; otherwise the add and its
  file would show as two tiles for a moment. A file of that name but another size was there
  before, and the add keeps showing beside it.
- **Results:** the host worker records the primary's results of its notes in one step, in
  order: each confirms its note, a filed add is marked filed, and a set-aside note is kept in
  `set_aside_notes` to show the user until they dismiss it (an add set aside stops showing at
  once). The notes up to the oldest unconfirmed one are those the outbox has results for, so the
  next ask for results starts after it, with no number kept for it.
- **A newer build's outbox:** as with a newer catalog, an older build never guesses. It leaves the
  file exactly as it is: no connection attaches it, so nothing shows over the catalog, and every
  outbox write is refused. The library still opens, and `outboxState` says how many notes wait in
  it, so the app can ask to update Prism to see and send them.
- **Paths:** notes name files with `/` between names, as entry IDs do on every system, so a note's
  path is the entry's ID. The outbox keeps each entry's place as the catalog does: its folder's
  path and its name.
- **Cost:** an empty outbox costs a read about nothing. Measured on a copy of a 1.9M-entry catalog
  with a 50,000-photo Trash note, 2,000 ratings, 200 renames and 1,000 adds pending (30 MB of
  outbox): reading what views lay over their orders took 63 ms once a generation; laying it over a
  whole-library order took 80 ms by name and 55 ms by date taken, beside the 550 ms the order
  itself takes; a screen of rows took 0.4–0.7 ms more on the reader; a whole tree listing 22 ms more
  while a folder edit waits.

The writer's thread answers the outbox's calls (`threads/outbox-writer.ts`) beside the catalog's,
on the writer's connection, so outbox writes queue with the catalog's and never hold up a read.

## Host sync concepts

- **Change numbers:** Every write that actually adds or changes a synced row stamps it with the
  catalog's next monotonic change number. Launch checks and weekly full reads that find unchanged
  files or folders stamp nothing, so clients never re-download rows that did not change.
- **Tombstones (`removed_rows`):** When a synced entry, folder, tag, entry adjustments row, folder
  rating or indexed-folder mark is deleted, a trigger records a small tombstone row with its change
  number and deletion time.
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
  while suppressing local folder and tombstone triggers so tiles are not recomputed per row. If the
  tree changed, `tree_listings` is invalidated in the final transaction so the writer rebuilds it
  lazily once writes go quiet, and view rebuilds wait until catch-up finishes. Small catch-ups apply
  in-place on the open writer thread so the reader's cache and open views stay warm; larger ones
  clone the catalog file first. On macOS APFS (and Linux copy-on-write filesystems), cloning the
  catalog file before applying changes takes about a millisecond because the filesystem shares
  unchanged disk blocks until modified. Applying the 4,096-row batches to that private clone with no
  readers open and swapping it into place keeps SQLite's WAL (write-ahead log) from growing huge and
  prevents reader stalls. On filesystems without copy-on-write clones, catch-up falls back to
  4,096-row transactions with WAL checkpoints between batches and a final truncate checkpoint. Past
  about 10% structural changes (not counting details-only updates such as EXIF or site counts),
  catch-up recommends a fresh snapshot instead. A catch-up's result names the folders that entries
  or subfolders left, and the folders renamed, by their paths before it, since the catalog keeps no
  record of where a removed row was.

## Hand-overs

`services/hand-over/` hands one connection's catalog of a library to another's, once:

- **Sending:** pages of photos and videos whose details were read, photos first, each in order of
  entry number through `entries_kind`, with a cursor the receiver keeps without reading. On a Mac a
  hand-over reads on a connection of its own, never the window's reader.
- **Keeping:** the receiver keeps each page in `handed_over_files` and how far it got in
  `hand_overs`, only for a details format this build reads. A page of another hand-over drops the
  last one's files first.
- **Adopting:** the details reader asks the writer to adopt what waits for the photos it is about
  to read; a file with the same path and size, and a modified time within the tolerance, takes the
  details. The writer's thread answers these calls beside the writer (`threads/hand-over-writer.ts`)
  and asks nothing of a library with no hand-over waiting.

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
- **IDs join names with `/` on every system.** SQL that joins a folder's path and a name, or finds
  what is inside a folder by a range of paths, uses `repositories/queries/entry-ids.ts`, and code
  outside the SQL uses `@prism/shared`'s ID steps, never `node:path`. The ratings file is the one
  exception: it keeps ratings by full paths of this system's own.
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
| outbox      | `pnpm turbo db:generate-outbox`                                                                    |
| check both  | `pnpm exec drizzle-kit check` and `pnpm exec drizzle-kit check --config drizzle-ratings.config.ts` |

A migration's folder name and SQL are recorded in users' catalogs, so they never change once
shipped. See [docs/development.md](../../docs/development.md#querying-the-photo-index) for more.
