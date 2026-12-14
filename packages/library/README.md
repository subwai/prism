# @prism/library

The Electron-free photo library engine. It reads a folder of photos and videos into its catalog,
reads photos' EXIF details, watches for changes on disk, applies ratings and renames, and moves
entries to the Trash and back. Both the desktop app's photo worker and Prism Host build on it.

It is split into layers by what each part talks to. The folder a file lives in names its layer, so
files carry no layer suffix.

## The layers

| Folder                                                          | What it's for                                                                                                               |
| --------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------- |
| `library/`                                                      | The library as a whole: opening a folder, checks of what the window sends, activity reporting, and joining the parts below. |
| `indexer/`, `details/`, `changes/`, `edits/`, `info/`, `trash/` | The services, a folder per feature. Each reads as short steps in the app's own words.                                       |
| `disk/`                                                         | Every call to the file system, as plain functions named for what they do on disk.                                           |
| `disk/share/`                                                   | What only a network share does: whether it is online, and whether a folder is on one.                                       |
| `disk/trash/`                                                   | Moving entries to the system Trash or Prism's Trash, and putting them back, without replacing anything.                     |
| `disk/safe-write/`                                              | The safe writer: every write into an original, its apply journal, and recovery after a crash.                               |
| `scheduler/`                                                    | Orders the disk work by priority: what is on screen first, then what is just ahead, then the background.                    |

`src/index.ts` is the package's entry point. The catalog has no folder here: the library reaches it
only through `@prism/catalog`'s client, so no catalog SQL lives in this package. The one database
of its own is the apply journal, a small SQLite file the safe writer keeps in `disk/safe-write/`. Desktop views, window
screen-tracking, and Electron message ports live in `@prism/main`'s photo worker, not here.

## Concepts

- **Entry ID:** A file or folder's path relative to the library's root folder, with `/` between
  names on every system and `.` for the root itself (see `@prism/shared`'s `entry-ids.ts`). Every
  ID from the window is checked to stay inside the library before touching the disk, and an ID
  becomes a path of this system's own only through `@prism/shared/entry-files`.
- **Inode:** The number a file system gives a file or folder, which stays the same when it is
  renamed or moved on the same disk.
- **Scope:** The folders a read covers: either one folder on its own, or that folder and every
  folder inside it.
- **Launch check and full read:** On launch, the indexer checks folders' modified and change times
  and lists only the ones that moved. Once a week (or when asked), a full read lists every folder
  again to catch files rewritten in place without changing their folder's times.
- **Prism's Trash:** A `.prism-trash` folder Prism moves trashed entries into, grouped into
  batches with a manifest so Undo and Put Back can restore them. Where it is, the Trash place, is
  decided in `trash/` by how the library is opened: inside the library's root for a host or a
  library with an ID file, where batches hold items by entry ID; at the top of a network share
  with no ID file, as always; or the system's Trash for a plain local folder. Moving into and out
  of it is always a rename, never a copy.
- **Manifest versions:** A batch at the top of a share keeps a version 1 manifest of full paths,
  which older builds read. A batch in the library's own Trash keeps version 2, of library paths
  with `/` and the names' exact characters, so a Mac over the share and a Windows host each put
  its items back under their own path to the library. One module in `disk/trash/` reads and
  writes both.
- **The one-time move of the share's Trash:** Once a library has an ID file, the share
  connection moves the older batches at the share's top into the library's Trash, in a background
  scheduler job. Each batch moves in a few steps that each leave a state the next try can finish
  from, so a crash, a quit or an offline share only pauses it. The steps are written out at the
  top of the batch move in `disk/trash/`.
- **Library ID file:** A small versioned JSON file (`.prism-library.json`) placed at a library's
  root only when an owner explicitly sets up a writing host. Opening a plain folder or SMB share
  never creates it, a host never recreates it automatically if it disappears, and folder listings
  and watchers ignore it so it never shows up in the gallery. It carries the library's ID plus
  safety flags (whether the library has no backup and whether the folder has ever been a primary)
  so a reinstalled host cannot lose them.
- **Safe writer:** Every write into an original photo goes through `disk/safe-write/`, which the
  share connection and Prism Host share. A change that keeps the file's length is written in
  place, through one handle opened under the narrow write lock, after checking the file's size,
  modified time and the exact bytes about to change. One that alters the length is written as a
  new copy under a hidden `.prism-new-…` name beside the file, flushed and checked, and swapped in:
  just before the swap the file is checked against its journal entry, the original is renamed
  into the `.prism-aside` folder at the library's root, the copy moved to its name, both without
  replacing anything, and the original deleted. Each move is flushed to disk, folder by folder,
  before the journal records it done or forgets it, so a power cut can't leave the journal ahead
  of the disk. The steps are written out at the top of each module. Writes take turns at a steady
  pace, and a new copy is refused while its disk is nearly full; the defaults, and where they come
  from, are in the writer's module.
- **Apply journal:** A SQLite file, whose place the caller chooses on a disk other than the
  library's, that records each change before it starts: the file's library path, its file ID,
  size and modified time, and the old bytes or the copy's and original's paths. A record is
  deleted once its change is checked. One writer owns a journal at a time; whatever it finds there
  when it opens it was left by a writer that is gone, and recovery finishes or undoes each such
  change once the library's folder can be reached. An original a swap couldn't delete keeps its
  record until it is deleted, and one whose name another file took is put back beside it, so none
  stays hidden in the aside folder. The desktop app names its journals after the library's ID, or
  the folder's path if it has none.
- **Library path:** A file's entry ID, as the apply journal and Trash manifests keep it. The
  journal's own module in `disk/safe-write/` is stricter than an ID: a record always names a file,
  never the library's own folder, and one that leads outside the library is refused.
- **File ID:** A file's own number on its disk, read through `@prism/fs-native` so it is exact,
  even ReFS's 128-bit IDs. A swap gives a file a new one, which the safe writer reports. Node
  rounds inodes above 53 bits, so any look at a file whose inode is kept goes through the helpers
  in `disk/` that read it exactly.
- **Missing is not empty (identity checks):** An unmounted drive, a drive letter that arrives late
  after a reboot, or an empty mount-point folder left behind must look offline to a host, never
  like an empty library whose photos were deleted. A writing host checks the library ID file; a
  read-only host cannot write into the library at all, so it checks the disk volume's identifier
  and the root folder's own file ID saved in its private data instead. Whenever that check fails,
  the library pauses as offline and removes nothing from the catalog.
- **Native directory listing:** Desktop SMB shares list folders with Node's standard folder and
  file-status calls. On a host's own local disk, opening two million files one by one lets Windows
  Defender inspect every open and takes tens of minutes. A host can instead pick the native folder
  reader backed by `@prism/fs-native`, which reads every child's kind, size, modified time, and
  exact file ID in 64 KiB batches straight from one folder handle, making zero per-file status
  calls while skipping symbolic links and ignored files just like the default reader.

## The rules

- **IDs are never paths.** An ID is built and taken apart with `@prism/shared`'s ID steps, never
  `node:path`, which would use `\` on Windows. It becomes a file's path only through
  `fileOfEntry`, and a path from the disk becomes an ID only through `entryIdOfRelativePath` or
  `entryIdOfFile`, all in `@prism/shared/entry-files`.
- **No Electron or UI imports.** This package runs in plain Node and in Electron's utility process,
  so it must never import `electron`, `@prism/main`, or `@prism/renderer`.
- **Only `disk/` touches the file system.** No other folder imports `node:fs`, `@prism/fs-native`,
  or `@prism/trash`. A service calls a `disk/` function instead, so it reads as the app's steps.
- **Disk work that grows with the library goes through the scheduler.** That's reading folders,
  reading photos' details, and thumbnails a consumer schedules on it. Actions the user asks for
  once, such as a rename, a rating, reading one photo's info or a run to the Trash, call `disk/`
  straight away, as do the checks that the share is online and the folder watcher.
- **A `disk/` function is a plain call.** It adds no wrapper object per entry and no extra look at
  the disk, because a library holds about two million entries on a share that answers slowly.
- **Look at each entry once per flow.** Pass on what an earlier look found, such as a path already
  resolved or the `Stats` a read returned, instead of looking again. A `disk/` function that
  already fails when nothing is there needs no look before it. A test counts the calls each flow
  makes, per folder and per photo, so a change that adds one shows there.
- **One walker walks the folders.** Each library's indexer has one walker. Scope reads, the
  watcher's new folders, launch checks and full reads mark folders due and hand it a lane of them;
  none walks folders itself. New code that needs folders looked at does the same.
- **Services read as steps in the app's own words.** A general mechanism, such as a queue or a
  cache with a limit, goes in a module of its own, named for what it is. Those any process can use
  are in `@prism/shared`; see [its README](../shared/README.md#general-mechanisms).
- **Tests live beside their code** in a sibling `__tests__/` directory.

## Where new code goes

| You're adding                  | Put it in                                                                                                  |
| ------------------------------ | ---------------------------------------------------------------------------------------------------------- |
| A new library feature          | A new folder beside the services, or the service folder it belongs to. `library/` joins it to the rest.    |
| A new kind of file-system call | A function in `disk/`, named for what it does on disk. If only a network share needs it, in `disk/share/`. |
| A new Trash disk helper        | `disk/trash/`, never importing `@prism/trash` or `@prism/fs-native` outside `disk/`.                       |
| A new write into originals     | A plan of the bytes to change, or of a new copy, handed to the safe writer; never a write of its own.      |
