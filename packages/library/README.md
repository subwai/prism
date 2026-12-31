# @prism/library

The Electron-free photo library engine. It reads a folder of photos and videos into its catalog,
reads photos' EXIF details, watches for changes on disk, applies ratings and renames, and moves
entries to the Trash and back. Both the desktop app's photo worker and Prism Host build on it.

It is split into layers by what each part talks to. The folder a file lives in names its layer, so
files carry no layer suffix.

## The layers

| Folder                                                                                       | What it's for                                                                                                               |
| -------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------- |
| `library/`                                                                                   | The library as a whole: opening a folder, checks of what the window sends, activity reporting, and joining the parts below. |
| `indexer/`, `details/`, `adjustments/`, `sidecars/`, `changes/`, `edits/`, `info/`, `trash/` | The services, a folder per feature. Each reads as short steps in the app's own words.                                       |
| `disk/`                                                                                      | Every call to the file system, as plain functions named for what they do on disk.                                           |
| `disk/share/`                                                                                | What only a network share does: whether it is online, and whether a folder is on one.                                       |
| `disk/trash/`                                                                                | Moving entries to the system Trash or Prism's Trash, and putting them back, without replacing anything.                     |
| `disk/safe-write/`                                                                           | The safe writer: every write into an original, in place or as a new copy.                                                   |
| `scheduler/`                                                                                 | Orders the disk work by priority: what is on screen first, then what is just ahead, then the background.                    |

`src/index.ts` is the package's entry point. The catalog has no folder here: the library reaches it
only through `@prism/catalog`'s client, so no SQL lives in this package. Desktop views, window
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
- **Library ID file:** A file (`.prism-library.json`) at a library's root that says the library
  keeps its own Trash, for the share connection as for a host. Prism only looks whether it is
  there: it never writes, reads or removes one, and folder listings and watchers ignore it, so it
  never shows up in the gallery.
- **Copy note:** A text file (`.prism-library-copy.txt`) Prism Host leaves in a folder that is only a
  copy of a library, so edits made in it wouldn't reach the library. This package puts it there,
  takes it out, and looks for it after each check of the share. The share connection makes its edits
  through a guard in `edits/` that refuses them while the note is there.
- **Safe writer:** Every write into an original photo or video goes through `disk/safe-write/`,
  which the share connection and Prism Host share. A change that keeps the file's length is written
  in place, through one handle opened under the narrow write lock, after checking the file's size,
  modified time and the exact bytes about to change. One that alters the length is written as a
  new copy under a hidden `.prism-new-…` name beside the file, flushed and checked, and atomically
  renamed into place after checking that nobody modified the original since it was read. The steps
  are written out at the top of each module. Writes take turns at a steady pace, and a new copy is
  refused while its disk is nearly full; the defaults, and where they come from, are in the
  writer's module.
- **File ID:** A file's own number on its disk, read through `@prism/fs-native` so it is exact,
  even ReFS's 128-bit IDs. A swap gives a file a new one, which the safe writer reports. Node
  rounds inodes above 53 bits, so any look at a file whose inode is kept goes through the helpers
  in `disk/` that read it exactly.
- **Missing is not empty (identity checks):** An unmounted drive, a drive letter that arrives late
  after a reboot, or an empty mount-point folder left behind must look offline to a host, never
  like an empty library whose photos were deleted. So a host checks the disk volume's identifier
  and the root folder's own file ID, which it saved in its private data as it was set up. That
  writes nothing into the library, which a read-only host may not do. Whenever the check fails,
  the library pauses as offline and removes nothing from the catalog.
- **Sidecars and Lightroom adjustments:** Companion `.xmp` sidecar files are never inserted as
  gallery entries. During each folder's existing listing, the indexer pairs `.xmp` files with their
  photos in memory (making zero extra status calls), preferring exact `<filename>.xmp` over
  `<stem>.xmp` and attaching a shared `<stem>.xmp` to a RAW photo ahead of a sibling non-RAW photo.
  The background reader in `adjustments/` reads unread `.xmp` files through the scheduler and
  stores parsed settings via `@prism/xmp-adjustments`, while `details/` parses any embedded XMP
  already loaded during a photo's EXIF read without a second read. Watcher events on `.xmp` files
  resync only the affected stems in that folder and report the paired photo's content change.
- **RAW files are never written:** A RAW photo's rating goes into its sidecar, and nothing else in the
  sidecar changes. `disk/` refuses to write a rating into a RAW file, whoever asks. The app's own
  write of a sidecar runs as a rewrite of the sidecar's ID and stores it in the catalog as written, so
  the watcher doesn't take it for another app's.
- **Paired moves:** Every rename, rescue, Trash run and put-back of a photo moves its sidecar too.
  `sidecars/` finds the sidecar and works out its new name, and `disk/` moves the two: the photo
  first, then the sidecar, and the photo back again if the sidecar can't go. A new way to move a
  photo goes through these rather than moving the photo alone.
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
  reading photos' details and sidecar adjustments, and thumbnails a consumer schedules on it. Actions the user asks for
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
