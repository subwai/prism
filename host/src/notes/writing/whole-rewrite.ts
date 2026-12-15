// An older Prism build writes a photo's rating with ExifTool, which writes the whole photo again
// over the same file: the file keeps its ID, but its length changes. Today's builds never do that:
// a rating written in place keeps the file's length, and one that needs more room is written as a
// new copy, which takes a new file ID. A host that writes while such a build writes over the share
// could have its in-place write land in the middle of a photo being rewritten, so seeing one turns
// the host's writing off; see `HostWriting`.
//
// A photo still being copied into the library looks the same if the watcher catches it partway:
// one file, listed at 1 MB, then at 6 MB. So a photo counts only if the catalog had listed it
// settled: its modified time, as the catalog listed it before the change, was at least five
// minutes before the change was seen. A file being copied in was written moments before, so it
// never counts, and neither does one the catalog first saw partway, whatever time a copy gives it
// at the end. An older build rates photos that have sat untouched, so its rewrites still count.
// A rewrite within five minutes of the photo's last change is missed; another app that rewrites
// a settled photo in place, such as Windows Explorer setting a rating, counts too, as a host's
// write could meet it the same way.
//
// Videos are left out: today's builds also write a video's tags at the end of the file, which
// changes its length where it is.

/** How long a photo must have gone unchanged, as the catalog listed it, for a rewrite to count. */
export const SETTLED_FOR_MS = 5 * 60 * 1000;

/** A file as the catalog listed it: its exact file ID, its size and its modified time. */
export interface ListedFileState {
  /** The file's exact ID on its disk, or `null` if the listing didn't say. */
  fileId: string | null;
  sizeBytes: number | null;
  modifiedMs: number | null;
}

/**
 * Whether a settled photo was rewritten whole where it is: it is the same file, by its ID, with
 * another length, and had gone unchanged for `SETTLED_FOR_MS` before `seenAtMs`. Anything the
 * listing doesn't say counts as no.
 */
export function isRewrittenWholeInPlace(change: {
  before: ListedFileState;
  after: ListedFileState;
  seenAtMs: number;
}): boolean {
  const { before, after, seenAtMs } = change;
  if (before.fileId === null || before.sizeBytes === null || before.modifiedMs === null) {
    return false;
  }
  const wasSettled = before.modifiedMs <= seenAtMs - SETTLED_FOR_MS;
  return wasSettled && before.fileId === after.fileId && before.sizeBytes !== after.sizeBytes;
}
