// An older Prism build writes a photo's rating with ExifTool, which writes the whole photo again
// over the same file: the file keeps its ID, but its length changes. Today's builds never do that:
// a rating written in place keeps the file's length, and one that needs more room is written as a
// new copy, which takes a new file ID. A host that writes while such a build writes over the share
// could have its in-place write land in the middle of a photo being rewritten, so seeing one turns
// the host's writing off; see `HostWriting`.
//
// Videos are left out: today's builds also write a video's tags at the end of the file, which
// changes its length where it is.

/** A file as the catalog listed it: its exact file ID and its size. */
export interface ListedFileState {
  /** The file's exact ID on its disk, or `null` if the listing didn't say. */
  fileId: string | null;
  sizeBytes: number | null;
}

/**
 * Whether a photo was rewritten whole where it is: it is the same file, by its ID, with another
 * length. Anything the listing doesn't say counts as no.
 */
export function isRewrittenWholeInPlace(before: ListedFileState, after: ListedFileState): boolean {
  if (before.fileId === null || before.sizeBytes === null || after.sizeBytes === null) {
    return false;
  }
  return before.fileId === after.fileId && before.sizeBytes !== after.sizeBytes;
}
