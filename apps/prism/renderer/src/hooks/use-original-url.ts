import { isHostLibrary } from '#data/hosts/host-media-urls';
import { showsPreviewFirst } from '#data/media/previews';
import { useLibrary } from '#hooks/use-library';
import type { PhotoEntry } from '@prism/shared';
import { useQuery } from '@tanstack/react-query';

/**
 * The URL to show `entry` with: its original, or for a photo that `showsPreviewFirst` a
 * screen-sized preview until `isZoomedIn`. The preview stays up while the original decodes, so
 * zooming in never flashes blank, and the original stands in for a preview that failed.
 * `undefined` while nothing has loaded, and `null` if the photo can't be shown.
 *
 * With `isUnedited`, it is the photo as it was before the edits made to it in Lightroom. What
 * showed before stays up until that has decoded, and the other way around.
 */
export function useOriginalURL(
  entry: PhotoEntry,
  isZoomedIn: boolean,
  isUnedited = false,
): string | null | undefined {
  const library = useLibrary();
  const hasPreview = showsPreviewFirst(entry, isHostLibrary(library.root), isUnedited);
  const preview = useQuery({
    ...library.media.previewQuery(library.root.session, entry, isUnedited),
    enabled: hasPreview,
  });
  const original = useQuery({
    ...library.originalQuery(entry, isUnedited),
    enabled: !hasPreview || isZoomedIn || preview.data === null,
  });
  if (!hasPreview) {
    // The preview is what showed before, if the photo's edits were just undone or turned off.
    return original.data === undefined ? preview.data : original.data;
  }
  // A placeholder is the photo with other edits. While that is all there is, zoomed in, it is the
  // original that showed, not the preview.
  const isOriginalBest = !original.isPlaceholderData || preview.isPlaceholderData;
  if (preview.data === null || (isZoomedIn && original.data && isOriginalBest)) {
    return original.data;
  }
  return preview.data ?? original.data ?? undefined;
}
