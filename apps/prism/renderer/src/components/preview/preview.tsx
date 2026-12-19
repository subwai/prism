import { FolderPeek } from '#components/preview/folder-peek';
import { MediaPeek, PhotoPeek } from '#components/preview/photo-peek';
import { shownEntry } from '#data/edits/pending-edits';
import { folderAt, trailIn } from '#data/tree/trails';
import { mediaOf } from '#data/urls';
import { useKnownFolders, useLibrary } from '#hooks/use-library';
import { useViewParams } from '#hooks/use-view-params';
import type { ViewSpec } from '@prism/shared';
import { useSuspenseQuery } from '@tanstack/react-query';
import { Suspense } from 'react';

/**
 * A folder's cover on its own. The folder's tile names its covers only by what finds their
 * thumbnails, so the whole photo, with its details and rating, is read by its ID.
 */
function CoverPeek({
  folderId,
  coverId,
  onClose,
}: {
  folderId: string;
  coverId: string;
  onClose: () => void;
}) {
  const library = useLibrary();
  const { edits, tree } = useKnownFolders(library);
  const folder = folderAt(tree, folderId);
  const { data: cover } = useSuspenseQuery(library.entryQuery(coverId));
  return cover && folder ? (
    <PhotoPeek
      browsing={{ count: 1, index: 0 }}
      selected={cover}
      coverOf={shownEntry(edits, folder).name}
      onClose={onClose}
    />
  ) : null;
}

/**
 * The preview the URL names, over the view: a photo or video, browsable among the photos and
 * videos of what `spec` shows, a folder, browsable into its subfolders, or a folder's cover.
 * An entry renamed in this window is found under its new name.
 */
export function Preview({
  spec,
  folderId,
  onOpenFolder,
}: {
  spec: ViewSpec;
  /** The folder the view shows, which a folder preview never goes up to. */
  folderId: string;
  onOpenFolder: (folderId: string) => void;
}) {
  const library = useLibrary();
  const known = useKnownFolders(library);
  const { preview, cover, showPreview, closePreview } = useViewParams();
  if (preview === null) {
    return null;
  }
  if (cover !== null) {
    return (
      <Suspense fallback={null}>
        <CoverPeek folderId={cover} coverId={preview} onClose={closePreview} />
      </Suspense>
    );
  }
  const trail = trailIn(library.root, known, preview);
  const folder = trail?.at(-1);
  if (trail && folder) {
    return (
      <FolderPeek
        folder={folder}
        canGoUp={trail.at(-2)?.id !== folderId}
        onMove={showPreview}
        onOpen={onOpenFolder}
        onClose={closePreview}
      />
    );
  }
  return (
    <Suspense fallback={null}>
      <MediaPeek
        media={library.view(mediaOf(spec))}
        entryId={preview}
        onSelect={(entry) => showPreview(entry.id)}
        onClose={closePreview}
      />
    </Suspense>
  );
}
