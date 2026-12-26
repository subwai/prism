# The host worker

When the user opens a library served by a paired Prism Host, main starts a `host-worker` utility
process instead of `photos-worker`. Both workers speak the exact same `PhotoBackend` protocol over
a direct `MessagePort` to the renderer window, so browsing, views, search, and the folder tree work
identically while direct local/SMB folders remain untouched.

## Why a separate worker, catalog, and HTTP/2 connection

- **Standalone per-host catalog:** Each host library keeps its own SQLite database file under
  `<userData>/host-catalogs/` rather than sharing the local `photo-index.db` and `ratings.db`.
  Small incremental catch-ups (up to 2 pages) apply in-place on the open catalog writer thread so
  SQLite's page cache and open views stay warm, while larger catch-ups and compressed zstd snapshots
  swap an APFS copy-on-write clone or restored file into place atomically without touching another
  library. If a catalog carries migrations newer than this build knows, it opens read-only so the
  user can keep browsing while being asked to update Prism.
- **Dedicated HTTP/2 connection:** `host-worker` opens its own pinned-mTLS HTTP/2 connection to
  Prism Host, separate from main's connection for admin calls and `media://original/` streaming.
  This keeps 170 MB snapshots and thumbnail streams off Electron IPC and prevents live viewer
  originals from queuing behind bulk catalog sync.
- **Offline-first browsing:** Every read (`listWholeTree`, views, search, entry metadata, numeric
  entry ID resolution, and cached thumbnails) answers straight from the local catalog copy and the
  shared 5 GB thumbnail cache with zero network waits. When the host is unreachable, background
  sync backs off gently without retry storms and tells main it is offline so main can listen on
  mDNS for a changed LAN address and push updated addresses back to the worker.

## Opening a library its host is still reading

A host's first read of a large library takes a while, and the library can be browsed from the
start. The worker restores the host's last snapshot, then reads what the host listed since, a page
at a time, and again each time the host says its catalog changed. When over a tenth of the library
changed, downloading a snapshot is quicker than reading the changes, but only if the host has made
a newer one: hosts make one every 15 minutes, and a first read outgrows it in seconds. Without a
newer one the worker reads the changes, however many there are.

Thumbnails work the same way. The worker asks for what is on screen, and asks again after each
catalog update and each reconnect. The host answers `missing` only for a thumbnail it can't make,
and the worker doesn't ask for that one again until it reconnects or the user refreshes.

## Another host standing in

While the library's own host can't be reached, thumbnails and originals come from another paired
host that has the same library, such as a mirror. `LibraryHosts` decides which host to read from, and
everything that reads files from a host asks it. The catalog, the outbox and the pinned downloads
only ever use the library's own host. `docs/architecture.md` (Viewing from a mirror while a host is
offline) has the rules.

## Edits through the outbox

A host library is edited through the outbox beside its catalog, never its files: the worker turns
each rating, rename, run to the Trash and added photo into a signed note, which shows at once, and
its outbox sync sends the notes and uploads the added photos to the primary host whenever it can
be reached. Added photos wait as copies in a folder beside the catalog. Whether a library may be
edited at all is decided by main when it opens it. `docs/architecture.md` (A Mac sending its edits)
has the steps.

## Pinned originals

`pinned-originals/` keeps read-only copies of the originals in the folders the user pinned, in a
folder beside the catalog that mirrors the library's paths, so they open with no host in reach.
The files on disk are the record of what is held; the catalog says what should be. Its general
steps (the saved pins and progress, the copies folder, what a folder needs, one download) are files of their
own, and `PinnedOriginals` strings them into passes. `docs/architecture.md` (Pinned originals)
has the flow and how disk use is bounded.

The added-files folder and the pinned copies folder are the only folders the worker ever deletes
files from.

## Rules

- **No local disk indexing or `hosts/` imports.** Everything about the library's files comes from
  the host's catalog snapshots, paged changes, and thumbnail streams. Only the entry file
  (`src/host-worker.ts`) imports Electron's `MessagePortMain` type.
- **Keep memory bounded.** Snapshots stream directly to a temporary file beside the catalog with
  resumable HTTP `Range` requests, and thumbnails stream frame-by-frame into the local 5 GB cache,
  cancelling stale streams immediately whenever the user scrolls.
- **Check what a window sends.** Every backend method validates its arguments with `#photos/validate`
  before querying the catalog.
