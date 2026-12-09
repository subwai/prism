import { Collection } from '#components/collection/collection';
import { EmptyCollection, type GalleryData, GalleryFrame } from '#components/gallery/gallery-frame';
import { useGalleryNavigation } from '#components/gallery/use-gallery-navigation';
import { isMedia } from '#data/entries';
import { useLayoutPreference } from '#data/preferences/layout-preferences';
import { mediaOf } from '#data/urls';
import { useLibrary } from '#hooks/use-library';
import { useRating } from '#hooks/use-rating';
import { useViewEntry, useViewState } from '#hooks/use-view';
import { useViewParams } from '#hooks/use-view-params';
import { useGlobalCommands } from '#keyboard/commands';
import type { PhotoEntry } from '@prism/shared';
import { useState } from 'react';

/**
 * A folder's photos, videos and subfolders as a grid, or with subfolders included, every photo
 * and video inside it. Photos and folders open as previews, and so do folders' covers.
 */
export function GridView({ data }: { data: GalleryData }) {
  const library = useLibrary();
  const { view } = data;
  const state = useViewState(view);
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const selected = useViewEntry(view, selectedId).entry ?? null;
  const [size] = useLayoutPreference('thumbnailSize');
  const navigation = useGalleryNavigation('grid', data.trail);
  const { preview, cover, slideshow, openPreview, setSlideshow } = useViewParams();
  // Previews the cover the folder's tile shows: the first cover not known to lack a thumbnail.
  // The worker sends no result for a cached thumbnail, so having none counts as ready. Nothing
  // opens until the catalog knows the folder's tile.
  function previewCover(folder: PhotoEntry) {
    const covers = folder.summary?.covers ?? [];
    const first =
      covers.find(
        (entry) => (library.media.thumbnailResult(entry.id)?.status ?? 'ready') === 'ready',
      ) ?? covers[0];
    if (first) {
      openPreview(first.id, { coverOf: folder.id });
    }
  }
  function open(entry: PhotoEntry) {
    if (entry.kind === 'directory') {
      navigation.open(entry.id);
    } else {
      openPreview(entry.id);
    }
  }
  const rating = useRating(selected);
  useGlobalCommands({
    // Rates the selection with focus anywhere else in the window, such as on the toolbar.
    ...rating.commands,
    // Toggles the slideshow of a photo being previewed; otherwise previews the selected (or
    // first) photo and starts one.
    slideshow() {
      if (preview !== null && cover === null && !library.trail(preview)) {
        setSlideshow(!slideshow);
        return;
      }
      const start =
        selected && isMedia(selected)
          ? Promise.resolve(selected)
          : library.view(mediaOf(view.spec)).then((media) => media.entry(0));
      start.then((entry) => entry && openPreview(entry.id, { play: true })).catch(() => null);
    },
  });
  return (
    <GalleryFrame data={data} mode="grid" selected={selected}>
      {state.count > 0 ? (
        <Collection
          view={view}
          selectedId={selectedId}
          onSelect={(entry) => setSelectedId(entry.id)}
          onOpen={open}
          onPreview={(entry) => openPreview(entry.id)}
          onPreviewCover={previewCover}
          size={size}
        />
      ) : (
        <EmptyCollection loading={state.loading} mode="grid" trail={data.trail} />
      )}
    </GalleryFrame>
  );
}
