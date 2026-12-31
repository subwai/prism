# @prism/media

What Prism knows about photo and video files: which files the library shows, how to read their
details and ratings, how to turn a format Chromium can't show into one it can, how to render
screen-sized previews and video stills, and how thumbnails are stored on desktop clients and
Prism Host. It runs in the main process, the photo workers, and Prism Host — never in the
window — as it uses Node, sharp, ExifTool, and ffmpeg. Videos' ratings and keywords are read
and written by `@prism/file-tags`, a package that stands on its own, never by ExifTool; ExifTool
only reads videos for everything the viewer's Info panel shows of a file. A photo's rating is
written in place by `@prism/file-tags` where it fits; otherwise `@prism/file-tags` writes a new
photo, which the caller swaps in. For a photo it refuses, `@prism/file-tags` has ExifTool write the
new photo, and never the photo itself: this package only tells it where ExifTool is. How it fits
into the app is in [docs/architecture.md](../../docs/architecture.md).

## Layout

| Where                             | What it holds                                                                                                                                                                                |
| --------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `src/`                            | Loose files here each know one thing about media files, such as formats, EXIF details, ratings, format conversion, screen-sized previews, ffmpeg video stills, or single-pass photo reading. |
| `src/rendering/`                  | Rendering of RAW photos and of photos with Lightroom edits, through `@prism/photo-engine`.                                                                                                   |
| `src/thumbnails/`                 | Thumbnail encoding, key naming, and the desktop local disk cache (kept within its 5 GB budget).                                                                                              |
| `src/thumbnails/thumbnail-index/` | The desktop cache's SQLite index, with its schema, migrations and queries, so pruning finds the thumbnails used longest ago without reading the folder.                                      |
| `src/thumbnails/pack/`            | The append-only packed thumbnail store for Prism Host: bounded ~128 MiB pack files, a bounded pool of read handles, compaction, and its SQLite index with migrations and queries.            |

Everything the rest of the app uses is exported from the package's entry, `src/index.ts`. After
changing the desktop thumbnail index's schema, run `pnpm turbo db:generate -F @prism/media` to
make its next migration; after changing the packed store's schema, run
`pnpm turbo db:generate-pack -F @prism/media`.

## Concepts

- **Pack files and compaction:** On Prism Host, a library of ~1.85 million photos needs ~21 GB of
  thumbnails. Storing each ~12 KB thumbnail as its own file on Windows NTFS wastes 4–7 GB in disk
  block slack and forces antivirus to inspect millions of tiny files. Instead, the packed store
  appends thumbnails end-to-end inside ~128 MiB _pack files_ (~170 files total) and keeps a SQLite
  index of each thumbnail's pack file, starting byte (_offset_), and length so any thumbnail reads
  in 1–2 ms. When a thumbnail is deleted or replaced, its old bytes stay in the pack file as unused
  _dead bytes_; _compaction_ periodically copies the remaining live thumbnails out of packs with too
  much dead space into a new pack file and deletes the old one. Clearing the store starts a new,
  empty index before it deletes the pack files, so a crash halfway never leaves an index that points
  at missing files.
- **Screen-sized previews:** A 2560 px long-edge WebP/JPEG (~200 KB) rendered for viewing photos
  away from home so stepping through photos stays fast on a home upload link without upscaling
  smaller images.
- **RAW photos and edits:** Sharp can't decode RAW files or apply Lightroom's edits, so
  `@prism/photo-engine` renders those photos from bytes already read. A RAW photo without edits shows
  the JPEG its camera put inside it where that is large enough, as developing RAW data takes seconds.
- **Frame pictures:** A 3840 × 2160 sRGB JPEG for a TV that hangs as a picture frame. A photo close
  to the TV's shape fills it, and any other is shown whole on a mat.

## Rules

- **It reads only the photo it is given.** It never walks the library or decides when to read a
  photo: the photo worker's scheduler does, in the order the window needs. Slow work, such as
  making a thumbnail, rendering a preview, reading a video still, compacting packs, or converting
  a photo, takes an `AbortSignal`, so work scrolled past can stop.
- **Know a format in one place.** What a file is, how it's read and how it's converted live here,
  so the worker, the main process, and the host ask rather than checking extensions themselves.
- **Thumbnail keys never change by accident.** A thumbnail's key includes how it was made, so
  changing its size or quality makes new keys and leaves the old thumbnails to be pruned. An edited
  photo's key also has its edits and the rendering's version, which is raised when edits render
  differently. A photo without edits must keep the key it has: a test compares it with fixed keys.
- **One query per function** in both SQLite indexes (`thumbnail-index/` and `pack/`), as in the
  catalog's repositories, and the cache or store combines them. Every query that sorts or
  searches by a secondary index names it (`INDEXED BY`), and a query-plan test checks it.
- **Keep memory bounded.** Never cache pack file contents in memory; keep open pack file handles
  bounded with `LRUCache`.
