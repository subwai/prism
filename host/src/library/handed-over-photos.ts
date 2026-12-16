import { entryThumbnailKey } from '#library/entry-thumbnail-key';
import { fileAsListed } from '#library/listed-photo-file';
import type { AdoptedPhoto, PhotoFile, UnreadPhoto } from '@prism/catalog';
import type { PhotoLibrary } from '@prism/library';
import type { PackedThumbnailStore } from '@prism/media';

/** What the media pass adopts handed-over photos through. */
export interface HandedOverSources {
  library: PhotoLibrary;
  packedStore: PackedThumbnailStore;
  onDetailsWritten?: () => void;
  onThumbnailPacked?: () => void;
}

/**
 * Of `photos`, those a hand-over from a Mac's catalog didn't bring. The catalog adopts the
 * details the Mac read of the same files, and each thumbnail that came with them moves to the
 * key its file has here. A photo adopted without a thumbnail gets one when a client asks.
 */
export async function withoutHandedOver(
  sources: HandedOverSources,
  photos: UnreadPhoto[],
): Promise<UnreadPhoto[]> {
  const { catalog, root } = sources.library;
  const files = photos.map((photo) => fileAsListed(root, photo)).filter((file) => file !== null);
  const adopted = await catalog.call('adoptHandedOver', files).catch((): AdoptedPhoto[] => []);
  if (adopted.length === 0) {
    return photos;
  }
  await moveHandedOverThumbnails(sources, adopted, files);
  sources.onDetailsWritten?.();
  const adoptedIds = new Set(adopted.map(({ id }) => id));
  return photos.filter((photo) => !adoptedIds.has(photo.id));
}

/** Keeps each handed-over thumbnail under the key of its file here, rather than the Mac's. */
async function moveHandedOverThumbnails(
  sources: HandedOverSources,
  adopted: AdoptedPhoto[],
  files: PhotoFile[],
): Promise<void> {
  const { packedStore } = sources;
  const byId = new Map(files.map((file) => [file.id, file]));
  for (const { id, thumbnailKey } of adopted) {
    const file = byId.get(id);
    const key = file && entryThumbnailKey(file);
    if (thumbnailKey === null || !key) {
      continue;
    }
    const bytes = await packedStore.get(thumbnailKey).catch(() => null);
    if (bytes && !packedStore.has(key)) {
      await packedStore.put(key, bytes);
      sources.onThumbnailPacked?.();
    }
    await packedStore.delete(thumbnailKey).catch(() => false);
  }
}
