import { canShowEdits, isRaw, type PhotoEntry } from '@prism/shared';

/** The longest edge of a screen-sized preview, in pixels. */
const PREVIEW_EDGE_PX = 2560;

/**
 * A query for a photo's or video's URL that changes with its edits, and with `revision` as its
 * file changes, so Chromium doesn't keep showing the picture before. Empty for a file with neither.
 */
export function versionQuery(
  entry: Pick<PhotoEntry, 'adjustmentsHash'>,
  revision: number,
): URLSearchParams {
  const query = new URLSearchParams();
  if (revision > 0) {
    query.set('v', String(revision));
  }
  if (entry.adjustmentsHash) {
    query.set('adjustments', entry.adjustmentsHash);
  }
  return query;
}

/**
 * The `media://preview/` URL of a screen-sized preview of `entry`, from the folder's worker or its
 * Prism Host; see `versionQuery` for `revision`.
 */
export function previewURL(sessionId: string, entry: PhotoEntry, revision = 0): string {
  const query = versionQuery(entry, revision);
  query.set('maxDimensionPx', String(PREVIEW_EDGE_PX));
  return `media://preview/${sessionId}/${encodeURIComponent(entry.id)}?${query.toString()}`;
}

/**
 * Whether `entry` shows a screen-sized preview until it is zoomed into, because its original is
 * slow to get: any photo on a Prism Host, away from home, and anywhere a RAW or edited photo, whose
 * original takes seconds to render.
 */
export function showsPreviewFirst(entry: PhotoEntry, isHost: boolean): boolean {
  if (entry.kind !== 'image') {
    return false;
  }
  const isEdited = Boolean(entry.adjustmentsHash) && canShowEdits(entry.name);
  return isHost || isRaw(entry.name) || isEdited;
}
