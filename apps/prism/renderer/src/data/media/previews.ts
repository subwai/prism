import { canShowEdits, isRaw, type PhotoEntry } from '@prism/shared';

/** The longest edge of a screen-sized preview, in pixels. */
const PREVIEW_EDGE_PX = 2560;

/** Which picture of a photo or video a URL is for. */
interface PictureVersion {
  /** How often the file changed since the library opened. */
  revision?: number;
  /** Whether to show the photo as it was before the edits made to it in Lightroom. */
  isUnedited?: boolean;
}

/**
 * Whether Prism shows `entry` with edits made in Lightroom, so there is an unedited original to
 * compare it with.
 */
export function showsLightroomEdits(entry: PhotoEntry): boolean {
  return entry.kind === 'image' && Boolean(entry.adjustmentsHash) && canShowEdits(entry.name);
}

/**
 * A query for a photo's or video's URL that changes with its edits, and with `revision` as its
 * file changes, so Chromium doesn't keep showing the picture before. Empty for a file with neither.
 */
export function versionQuery(
  entry: Pick<PhotoEntry, 'adjustmentsHash'>,
  { isUnedited = false, revision = 0 }: PictureVersion,
): URLSearchParams {
  const query = new URLSearchParams();
  if (revision > 0) {
    query.set('v', String(revision));
  }
  if (isUnedited) {
    query.set('unedited', '1');
  } else if (entry.adjustmentsHash) {
    query.set('adjustments', entry.adjustmentsHash);
  }
  return query;
}

/**
 * The `media://preview/` URL of a screen-sized preview of `entry`, from the folder's worker or its
 * Prism Host.
 */
export function previewURL(
  sessionId: string,
  entry: PhotoEntry,
  version: PictureVersion = {},
): string {
  const query = versionQuery(entry, version);
  query.set('maxDimensionPx', String(PREVIEW_EDGE_PX));
  return `media://preview/${sessionId}/${encodeURIComponent(entry.id)}?${query.toString()}`;
}

/**
 * Whether `entry` shows a screen-sized preview until it is zoomed into, because its original is
 * slow to get: any photo on a Prism Host, away from home, and anywhere a RAW or edited photo, whose
 * original takes seconds to render. With `isUnedited`, an edited photo's own file is shown instead.
 */
export function showsPreviewFirst(entry: PhotoEntry, isHost: boolean, isUnedited = false): boolean {
  if (entry.kind !== 'image') {
    return false;
  }
  return isHost || isRaw(entry.name) || (!isUnedited && showsLightroomEdits(entry));
}
