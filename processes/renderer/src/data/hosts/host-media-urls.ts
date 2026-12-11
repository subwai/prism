import type { PhotoEntry, PhotoRoot } from '@prism/shared';

/** Target longest-edge size in pixels for fast screen-sized previews streamed from a Prism Host. */
export const SCREEN_PREVIEW_MAX_DIMENSION_PX = 2560;

/** Whether `root` is served by a paired Prism Host rather than a local or SMB folder. */
export function isHostLibrary(root: Pick<PhotoRoot, 'source'>): boolean {
  return root.source?.kind === 'host';
}

/**
 * Whether edits (rating, renaming, moving to Trash) are blocked for `root`, such as a Phase 1
 * read-only Prism Host or a catalog migrated by a newer Prism build.
 */
export function isReadOnlyLibrary(root: Pick<PhotoRoot, 'readOnly' | 'updateRequired'>): boolean {
  return Boolean(root.readOnly || root.updateRequired);
}

/** Plain-English explanation shown when a user hovers or encounters a disabled edit control. */
export function readOnlyReason(root: Pick<PhotoRoot, 'source' | 'updateRequired'>): string {
  if (root.updateRequired) {
    return root.updateRequired;
  }
  if (isHostLibrary(root)) {
    return 'This Prism Host library is read-only. Editing through a host is not enabled yet.';
  }
  return 'This library is open read-only.';
}

/**
 * Builds the `media://preview/` URL that streams a screen-sized (~2560 px) preview of `entryId`
 * from a Prism Host session. Appends `v=<revision>` after a file changes so Chromium does not keep
 * showing the previous bytes.
 */
export function hostPreviewURL(sessionId: string, entryId: string, revision = 0): string {
  const query = new URLSearchParams({
    maxDimensionPx: String(SCREEN_PREVIEW_MAX_DIMENSION_PX),
  });
  if (revision > 0) {
    query.set('v', String(revision));
  }
  return `media://preview/${sessionId}/${encodeURIComponent(entryId)}?${query.toString()}`;
}

/**
 * Whether the viewer should start with a fast screen-sized preview instead of fetching the full
 * original. Only photos on a Prism Host use previews while fit-to-screen; direct local/SMB
 * folders, videos (which stream with HTTP byte ranges), and zoomed-in photos always use the full
 * original.
 */
export function shouldUseHostPreview({
  entryKind,
  isHost,
  wantsOriginal,
}: {
  entryKind: PhotoEntry['kind'];
  isHost: boolean;
  wantsOriginal: boolean;
}): boolean {
  return isHost && entryKind === 'image' && !wantsOriginal;
}
