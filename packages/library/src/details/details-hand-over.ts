import type { CarryThumbnail } from '#edits/rating';
import { type AdoptedPhoto, type Catalog, NOTHING_ADOPTED, type PhotoFile } from '@prism/catalog';
import { listedThumbnailKey, mediaKind } from '@prism/media';
import { runAFewAtATime } from '@prism/shared';

/**
 * How many handed-over thumbnails are copied in the cache at once: enough to keep local SSD
 * copies brisk without saturating libuv's thread pool or starving visible thumbnails.
 */
export const THUMBNAILS_CARRIED_TOGETHER = 4;

/**
 * Adopts photos' details from a catalog hand-over before the reader reads their files, and
 * reclaims expired hand-overs once nothing is left to read.
 */
export interface DetailsHandOver {
  /**
   * Adopts any handed-over details matching `files`, and returns the IDs of the photos that were
   * adopted.
   */
  adopt: (files: PhotoFile[]) => Promise<readonly string[]>;
  /** Drops hand-overs that went quiet, and any thumbnails waiting with them. */
  reclaim: () => Promise<void>;
}

/**
 * Copies each thumbnail a hand-over brought under the key of its file as listed here, a few at a
 * time so a large hand-over never floods the file system or thumbnail cache. Stops starting new
 * copies as soon as `signal` aborts. A thumbnail that fails to carry is made again when shown.
 */
async function carryAdoptedThumbnails(options: {
  adopted: AdoptedPhoto[];
  carryThumbnail: CarryThumbnail;
  files: PhotoFile[];
  signal: AbortSignal;
}): Promise<void> {
  const { adopted, carryThumbnail, files, signal } = options;
  const byId = new Map(files.map((file) => [file.id, file]));
  const pairs: { from: string; to: string }[] = [];
  for (const { id, thumbnailKey } of adopted) {
    const file = byId.get(id);
    if (thumbnailKey !== null && file) {
      pairs.push({ from: thumbnailKey, to: listedThumbnailKey(file, mediaKind(id) === 'video') });
    }
  }
  let next = 0;
  await runAFewAtATime({
    limit: THUMBNAILS_CARRIED_TOGETHER,
    run: async (keys) => {
      await carryThumbnail(keys).catch(() => null);
    },
    takeNext: () => {
      if (signal.aborted) {
        return null;
      }
      const pair = pairs[next] ?? null;
      next += 1;
      return pair;
    },
  });
}

/**
 * Default hand-over adoption for a desktop library: adopts matching rows from the catalog, copies
 * their cached thumbnails with bounded concurrency, and prunes hand-overs that went quiet.
 */
export function defaultDetailsHandOver(sources: {
  carryThumbnail: CarryThumbnail;
  catalog: Catalog;
  signal: AbortSignal;
}): DetailsHandOver {
  const { carryThumbnail, catalog, signal } = sources;
  return {
    async adopt(files) {
      // The thumbnails of photos it didn't adopt stay: on a Mac they are the host library's own.
      const { adopted } = await catalog.call('adoptHandedOver', files).catch(() => NOTHING_ADOPTED);
      await carryAdoptedThumbnails({ adopted, carryThumbnail, files, signal });
      return adopted.map(({ id }) => id);
    },
    async reclaim() {
      await catalog.call('pruneHandOvers');
    },
  };
}
