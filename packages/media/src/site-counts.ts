import type { SiteCounts as CountsInFile } from '@prism/file-tags';
import { readXmpSiteCounts } from '@prism/file-tags/internals';
import type { PhotoExif, SiteCounts } from '@prism/shared';

// What the site a file was saved from counted of it, such as its likes and views. Whatever saved
// the file wrote them into it: videos keep them with their rating, which `@prism/file-tags`
// reads, and photos keep them in XMP, which `@prism/file-tags` reads in the same way, so both
// follow one set of rules for what counts.

/**
 * The counts of `counts` that Prism sorts and filters by, and when they were counted. Dislikes
 * are left out, as nothing in Prism uses them.
 */
export function siteCountsFrom(counts: CountsInFile | undefined): SiteCounts | undefined {
  if (!counts) {
    return undefined;
  }
  const { likeCount, viewCount, approvalPercent, countedAt } = counts;
  return {
    countedMs: countedAt.getTime(),
    ...(likeCount === undefined ? {} : { likeCount }),
    ...(viewCount === undefined ? {} : { viewCount }),
    ...(approvalPercent === undefined ? {} : { approvalPercent }),
  };
}

/** The site counts an XMP packet holds, if it says when they were counted. */
export function siteCountsInXmp(packet: string | undefined): SiteCounts | undefined {
  return packet === undefined ? undefined : siteCountsFrom(readXmpSiteCounts(packet));
}

/** `exif` with `siteCounts` added, if there are any. */
export function withSiteCounts(exif: PhotoExif, siteCounts: SiteCounts | undefined): PhotoExif {
  return siteCounts ? { ...exif, siteCounts } : exif;
}
