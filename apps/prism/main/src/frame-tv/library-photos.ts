import type { PhotoBackendClient } from '#photos/main/client';
import { handleMediaRequest } from '#photos/main/media-protocol/media-protocol';
import { type Session, sessionOfLibrary } from '#photos/main/sessions';
import { generateFramePicture } from '@prism/media';
import type { PhotoEntry, ViewSpec } from '@prism/shared';

/** How often to try for a photo that wasn't shown lately before showing one again. */
const PICKS = 8;
/** The size to ask a host for: enough to fill a 4K screen with. */
const HOST_PREVIEW_PX = 4096;

/** The photos of an open library, to pick from and to make pictures for the TV of. */
export interface LibraryPhotos {
  /** Picks any photo `spec` shows, unlike those in `recentIds` if it can; `null` if it has none. */
  pick: (spec: ViewSpec, recentIds: ReadonlySet<string>) => Promise<PhotoEntry | null>;
  /** The photo as the TV shows it. */
  readPicture: (entryId: string) => Promise<Uint8Array>;
}

/** A library's worker, which holds its views. */
export type ViewWorker = Pick<PhotoBackendClient, 'call'>;

/**
 * Picks a photo at random from what `spec` shows. It opens a view for just as long as it takes, so
 * nothing of the library is kept in memory between photos, however many it shows. The view is by
 * name, as that order needs nothing read from the photos and chance decides anyway.
 */
export async function pickPhoto(
  worker: ViewWorker,
  spec: ViewSpec,
  recentIds: ReadonlySet<string>,
): Promise<PhotoEntry | null> {
  const { count, version, viewId } = await worker.call('openView', {
    ...spec,
    descending: false,
    show: 'images',
    sort: 'name',
    suggesting: false,
  });
  try {
    let picked: PhotoEntry | null = null;
    const tries = count === 0 ? 0 : PICKS;
    for (let tried = 0; tried < tries; tried += 1) {
      const index = Math.floor(Math.random() * count);
      const rows = await worker.call('viewRows', viewId, version, index, 1);
      picked = rows?.[0] ?? picked;
      if (picked && !recentIds.has(picked.id)) {
        break;
      }
    }
    return picked;
  } finally {
    await worker.call('closeView', viewId);
  }
}

/** The URL of the photo: the file itself in a folder, and from a host, a picture large enough. */
function photoURL(session: Session, entryId: string): string {
  const place = `${session.id}/${encodeURIComponent(entryId)}`;
  switch (session.kind) {
    case 'folder': {
      return `media://original/${place}`;
    }
    case 'host': {
      return `media://preview/${place}?format=jpeg&maxDimensionPx=${HOST_PREVIEW_PX}`;
    }
    // No default
  }
}

/** Reads the photo the way the window does, which converts HEIF and finds a host's originals. */
async function readPhoto(session: Session, entryId: string): Promise<Uint8Array> {
  const response = await handleMediaRequest(new Request(photoURL(session, entryId)));
  if (!response.ok) {
    throw new Error('A photo couldn’t be read. The drive it is on may be offline.');
  }
  return new Uint8Array(await response.arrayBuffer());
}

/** The photos of the library `libraryKey` names, or `null` while no window has it open. */
export function photosOfLibrary(libraryKey: string): LibraryPhotos | null {
  const session = sessionOfLibrary(libraryKey);
  const worker = session?.client;
  if (!session || !worker) {
    return null;
  }
  return {
    pick: (spec, recentIds) => pickPhoto(worker, spec, recentIds),
    readPicture: async (entryId) => generateFramePicture(await readPhoto(session, entryId)),
  };
}
