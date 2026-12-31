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
 */
export function useOriginalURL(entry: PhotoEntry, isZoomedIn: boolean): string | null | undefined {
  const library = useLibrary();
  const hasPreview = showsPreviewFirst(entry, isHostLibrary(library.root));
  const preview = useQuery({
    ...library.media.previewQuery(library.root.session, entry),
    enabled: hasPreview,
  });
  const original = useQuery({
    ...library.originalQuery(entry),
    enabled: !hasPreview || isZoomedIn || preview.data === null,
  });
  if (!hasPreview) {
    // The preview is what showed before, if the photo's edits were just undone.
    return original.data === undefined ? preview.data : original.data;
  }
  if (preview.data === null || (isZoomedIn && original.data && !original.isPlaceholderData)) {
    return original.data;
  }
  return preview.data ?? original.data ?? undefined;
}
