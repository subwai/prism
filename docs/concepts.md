# Concepts and terms

[← Back to the README](../README.md) · [Architecture](architecture.md) · [Development](development.md) · [Releasing](releasing.md)

High-level concepts and names that span Prism's architecture, explained in everyday words.
Package-specific and low-level details (such as SQLite internals, media container formats, or
cryptography) live closer to the code, in each package's `README.md` or in comments beside the
code itself.

- [The catalog and views](#the-catalog-and-views)
- [Files, shares and Prism's Trash](#files-shares-and-prisms-trash)
- [The window and Electron](#the-window-and-electron)
- [Prism Host and sync](#prism-host-and-sync)

## The catalog and views

- **Catalog:** Prism's local SQLite database of what it knows about a library—folder names, file
  sizes, dates, camera details, ratings and folder covers. The window reads only the catalog, so
  opening folders and scrolling stay instant even when the photos sit on a slow or offline network
  share.
- **View and view version:** A _view_ is one open gallery's filtered and sorted list of entries,
  held in the library worker so the window only keeps the rows currently on screen. Each time the
  contents or sort change, the worker issues a new _view version_ number and the window re-reads
  its visible pages rather than patching lists in place.
- **Tree listing:** A ready-made compact snapshot of every folder in the library, kept in the
  catalog so the sidebar tree opens in a few milliseconds without asking the disk or rebuilding
  tens of thousands of folder objects on every launch.
- **Folder tile and covers:** What a folder shows in the grid, filmstrip or sidebar—whether it is
  empty, whether it has subfolders, and up to four preview thumbnails (_covers_). Covers are
  stored right on the folder's catalog row so rendering a tile never makes a second call.
- **Facets:** The filter choices available in the current folder—cameras, lenses, tags, ratings,
  and site counts—along with how many items match each choice.

## Files, shares and Prism's Trash

- **Entry ID:** A file or folder's place inside its library: its folders' names and its own,
  joined by `/` on every system, such as `2019/Beach/IMG_0412.jpg`, with `.` for the library's own
  folder. The catalog, notes and the window all use this one form, so a catalog a Windows host
  built reads the same on a Mac. Prism turns an ID into a path of the system's own, with `\` on
  Windows, only where it touches the disk. A catalog an older Windows build wrote, with `\` in its
  IDs, is rewritten once as it opens.
- **SMB share:** A shared folder on another computer or NAS reached over the local network (using
  Windows' Server Message Block protocol). Over SMB, listing folders is much slower than on a local
  disk, and the network can stall or drop at any time.
- **Prism's Trash (`.prism-trash`):** A hidden folder Prism creates when the operating system's
  own Trash cannot hold or undo moves on that volume. A library served by Prism Host, or one with a
  library ID file, keeps it inside the library's root folder, so the host and the share connection
  see the same Trash; a plain network share keeps it at the share's top, as it always has. Moving
  files into it is an instant rename on the same disk, and a small manifest records where each
  file came from so Undo and Put Back work reliably. Once a library gets an ID file, the share
  connection moves its older batches from the share's top into the library, once and safely.

- **In-place write and swap-in:** The two ways Prism writes a rating into a photo without ever
  risking a half-written file. An _in-place_ write changes only a few bytes inside the file,
  keeping its length, so a write that stops partway can't cut it short; a JPEG's rating goes into
  the spare whitespace its XMP metadata keeps for edits. Where that can't be done, the file is
  written anew under a hidden name beside it, flushed to disk and checked, taking the old file's
  creation date and extended attributes (where Finder keeps its tags), and atomically renamed into
  place.
- **Safe writer:** The one way Prism writes into an original photo or video, used by the share
  connection and Prism Host. It does both kinds of write above, checks that nobody else modified
  the file since it was read, spaces a long run of writes out so it never floods the disk, and
  refuses a new copy while the disk is nearly full.
- **Narrow write lock:** On Windows, the safe writer opens a file so that others can still read it
  but not write it, for the ten or so milliseconds of one write. Windows then makes a Mac over the
  share send any writes it still holds in its cache first, and a writer that collides waits a
  moment and tries again. macOS and Linux have no such lock, so there it is a plain open.
- **Parity pool write hole:** On a Windows Storage Spaces parity pool with no journal disk, a
  power cut during a small write can damage other files that share the same stripe of disks. A
  pool like that needs a UPS or a journal SSD before any new writer touches it.

## The window and Electron

- **Main process, preload, renderer, and utility process:** Electron splits the app into separate
  programs for safety and speed. The _main process_ owns native windows, menus and disk access. The
  _renderer_ is the sandboxed web page that draws the UI and cannot touch Node or the disk. The
  _preload_ is a tiny bridge script that hands the renderer a narrow, checked set of functions. A
  _utility process_ (Prism's library worker) is a background Node process that does heavy indexing
  and catalog work without freezing the window or the main process.
- **Opaque IDs:** The window treats entry and folder IDs as strings it passes back to the
  worker—it never turns one into a path on disk or assumes where files live. It only takes IDs
  apart, with the same steps as the worker, to find the folder an entry is in.

## Prism Host and sync

- **Prism Host:** A small background server running on the machine that holds the photos, so it
  reads the library from its own disks and serves catalog updates, thumbnails and originals to
  clients at home or away.
- **Pack files (packed thumbnails):** Instead of keeping ~2 million thumbnails as separate tiny
  files on the host's disk, Prism Host packs them end-to-end inside ~170 large container files
  indexed by SQLite. That avoids gigabytes of disk block slack and antivirus overhead while still
  reading any thumbnail in 1–2 ms. A thumbnail is made the first time someone views its photo,
  unless the host is set to make them all in the background. See `@prism/media`'s [README](../packages/media/README.md) for
  how pack files and compaction work.
- **Screen-sized preview:** A sharp resized copy of a photo (up to 2560 pixels on the long edge,
  around 200 KB) sent to the viewer when browsing away from home—looking identical at fit-to-screen
  size while loading much faster over a home upload link. Zooming in fetches the full original.
- **Pinned public keys and PAKE pairing:** Instead of accounts, passwords or certificate
  authorities, devices pair once with a short one-time code and save each other's public-key
  fingerprint. Every connection after that verifies those saved keys directly. See `@prism/sync`'s
  [README](../packages/sync/README.md) for how pairing and transport work.
- **Catalog snapshots and catch-up:** A new client downloads one compressed copy (_snapshot_) of
  the host's catalog so browsing works locally right away, then stays current by fetching only rows
  changed since its last _change number_. Each catalog also carries a random _epoch_ ID that rotates
  on rebuild or rollback so clients know when to take a fresh snapshot instead of catching up. See
  `@prism/catalog`'s [README](../packages/catalog/README.md) for how change numbers, 90-day
  tombstones and copy-on-write clone swaps work.
- **Catalog hand-over:** A one-time gift of what one connection's catalog read to the other's, when
  the same library is reached both through the share and through a host, so the receiver doesn't
  read every photo again. Only photos' details and thumbnails travel; the receiver adopts each
  when its own read finds the same file: same path, same size, modified time within 2 seconds.
  See [architecture](architecture.md#handing-a-catalog-over).
- **Edit notes and the outbox:** Through a host, an edit is not written into the photo on the Mac.
  It becomes a small signed _note_, such as "rate `2019/Beach/IMG_0412.jpg` 4 stars", that records
  what the device saw (the file's path, size and modified time) and waits in the Mac's _outbox_
  until the primary host applies it. A note is applied only to a file that still matches what it
  saw, in its place or in Prism's Trash; otherwise it is set aside and shown. A bulk Trash run is
  one _scope note_ that lists the files it planned, rather than thousands of notes. See
  `@prism/sync`'s [README](../packages/sync/README.md) for the note format.
- **Overlay:** While notes and added files wait in the outbox, every read of the Mac's catalog
  copy lays them over it, so views, filters, search, the tree and Trash plans show the edit at once
  and after a restart. A note stops showing once it is _settled_: the primary has confirmed it and
  the Mac's catalog has caught up with the change. See `@prism/catalog`'s
  [README](../packages/catalog/README.md#the-outbox).
- **Edit rights through a host:** A library opened from a host can be edited only by an owner's
  or a member's Mac, and only while that host is the library's _primary_; otherwise it opens
  read-only and says why. Edits made while the primary can't be reached wait in the outbox and go
  when it is back; the activity panel shows what waits and why.
- **Pinned originals:** A folder of a host library, or the whole library, that the user asked this
  Mac to keep the originals of. The Mac downloads a read-only copy of each photo and video in it
  in the background, so they open with no host in reach. The copies never take more than the
  pinned folders hold, and downloads stop before the Mac's disk has under 10 GiB free. See
  [Pinned originals](architecture.md#pinned-originals).
- **Set-aside notes:** A note the primary didn't apply, because the file changed outside Prism
  since, is gone, or the plan of a Trash run changed, is kept on the Mac to show the user until
  they dismiss it. The edit stops showing once the Mac's catalog catches up.
- **Uploads and staging (`.prism-uploads`):** A photo added on a Mac through a host is sent to
  the primary host as an _upload_, named by a hash of its bytes and its size, so a cut-off upload
  carries on where it stopped and two devices sending the same file share one upload. It waits in
  a hidden `.prism-uploads` folder at the library's root, on the same disk as the library, so
  putting it in its folder is a rename rather than a copy. Every connection ignores that folder.
- **Duplicate check:** Before filing an upload, the primary checks whether the library already
  holds the same file: first files of the same size, then their first and last 64 KB, and only then
  a hash of the whole file, which it keeps so no file is read whole twice. A duplicate is kept once,
  and the device is told where it already is.
- **Note applier:** The part of a primary host that applies devices' notes to its library: each
  device's notes in the unbroken order the device numbered them, one at a time, by the merge rules,
  writing into originals only through the safe writer. Each note's result names the catalog change
  that holds it, so the device knows when to drop it from its outbox.
- **Owner confirmation:** A note that moves or renames more than about 500 items at once, such as a
  large Trash run or the rename of a big folder, waits until an owner confirms it in the app, so one
  mistaken run can't reshape the library on its own. An owner can also set aside a note whose clock
  is more than a day ahead.
- **Read-only fallback (pause in writing):** If a primary host sees a photo that had sat unchanged
  written whole again in place, as older Prism builds rate photos over the share, it stops writing
  into its library until an owner turns writing back on, so its own writes can never meet such a
  rewrite in the same file. A photo still being copied in doesn't count.
- **Hybrid logical clock (HLC):** A timestamp made of the wall clock plus a small counter that
  never goes backwards, even when a device's clock is wrong. It decides which of two edits came
  later; when two devices read the same time, the device ID breaks the tie.
- **Merge rules:** When notes from different devices touch the same thing, fixed rules decide, so
  nobody ever resolves a conflict by hand: the later edit wins, Trash wins over an edit while
  keeping a rating or keyword for Put Back, and a name already taken gets " (2)". The rules are part
  of the note format version, so two builds never merge differently.
- **Operation log:** The primary host's ordered list of every change it made to its library's
  files: a file added, changed, moved, deleted, sent to the Trash or put back. A _mirror_ host
  pulls it one way and applies it in order to stay an exact copy. Each entry names the hash of
  the one before it, so a missing or altered entry is caught before it touches a file. It starts
  at the primary's signed record and is kept while a mirror still needs it, up to 90 days or 1 GB.
  See `@prism/sync`'s [README](../packages/sync/README.md) for the format.
- **Block hashes and patches:** For files over 16 MiB, mostly videos, a host keeps a fingerprint
  of each 4 MiB piece, so when part of a large file changes only the changed pieces travel to
  mirrors. Prism's own edits, such as a rating, send just the bytes they wrote.
- **Primary number:** A count, signed by an owner's device, of which host is the library's
  primary. The first can be signed by the host itself, when it is made the primary in Prism Host. It only ever goes up when an owner moves the role, so an old primary that comes back
  after a switch sees a higher number naming another host and never writes again.
- **Mass-change pause:** A mirror stops pulling before it would delete, or take outside rewrites
  of, more than 500 files within a day, until an owner confirms. Sync copies mistakes too; this
  keeps a mass delete or ransomware on the primary from reaching every copy.
- **Comparison with the primary:** How a new mirror finds the files that were there before the
  operation log began: it goes through all the primary holds, and follows the log from there. It
  compares again every week, and when the log can't bring it up to date, and then also deletes what
  the primary no longer has. A mirror can start from a copy of the library someone carried there on
  a disk, and then downloads only what differs.
- **Missing files:** The files a mirror should hold but hasn't copied yet. A mirror first applies
  the log's moves and deletes, and copies files after, so a file can move or go while it is
  missing.
- **Kept files:** What a mirror replaced or deleted, kept on its own disk for 30 days by default,
  so a mistake on the primary can be undone.
- **Copy note (`.prism-library-copy.txt`):** A small text file Prism Host leaves in a library folder
  that is only a copy: a mirror's, or an old primary's. Edits made straight in that folder, as over a
  network share, would never reach the library, so Prism opens it read-only and says why. The note
  binds only Prism: other programs, and the share itself, work as ever.
