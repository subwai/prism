import { useGalleryNavigation } from '#components/gallery/use-gallery-navigation';
import type { ViewMode } from '#data/entries';
import { type FolderTrail, trailBelow, trailIn } from '#data/tree/trails';
import { useKnownFolders, useLibrary, useShownEntry } from '#hooks/use-library';
import { Breadcrumbs } from '@prism/design-system';
import type { PhotoEntry } from '@prism/shared';

/**
 * Where `entry` is, from the open folder down: the folders between them, then the entry itself.
 * Clicking a folder opens it. A view that takes in subfolders shows photos from deep inside it,
 * so the name alone would not say where one is.
 */
export function PhotoPath({
  mode,
  trail,
  entry,
}: {
  mode: ViewMode;
  /** The open folder's trail, from the library's folder down. */
  trail: FolderTrail;
  entry: PhotoEntry;
}) {
  const library = useLibrary();
  const known = useKnownFolders(library);
  const navigation = useGalleryNavigation(mode, trail);
  const shown = useShownEntry(entry);
  const folders = trailBelow(trail, trailIn(library.root, known, entry.parentId) ?? []);
  return (
    <Breadcrumbs
      label="Path from the open folder"
      className="text-sm"
      items={[
        ...folders.map((folder) => ({ key: folder.id, label: folder.name })),
        { key: shown.id, label: shown.name },
      ]}
      onSelect={(index) => {
        // The last one is the entry itself, already selected.
        const folder = folders[index];
        if (folder) {
          navigation.open(folder.id);
        }
      }}
    />
  );
}
