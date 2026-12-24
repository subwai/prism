import { type CatalogDatabase, transaction } from '#database/catalog-database';
import { countHandedOverFiles, hasHandedOverFiles } from '#repositories/handed-over-files';
import type { PhotoFile } from '#services/details/reusable-details';
import { type CatalogHandOverState, handOverState } from '#services/hand-over/hand-over-state';
import {
  type HandOverPageToKeep,
  keepHandOverPage,
  type KeptPage,
  pruneHandOvers,
} from '#services/hand-over/keep-pages';
import type { CatalogWrite } from '#services/writes/write-catalog';
import type { AdoptedPhoto, WriteResult } from '#services/writes/write-result';

/** What adopting handed-over photos did. */
export interface HandOverAdoption {
  /** The photos adopted, with the keys their handed-over thumbnails wait under. */
  adopted: AdoptedPhoto[];
  /**
   * The keys of the thumbnails that came with photos it didn't adopt, as their files changed,
   * for a caller that keeps them only for adoption to drop them.
   */
  leftThumbnails: string[];
}

/** What adopting comes to when none of the photos were handed over. */
export const NOTHING_ADOPTED: HandOverAdoption = { adopted: [], leftThumbnails: [] };

/**
 * What the writer's thread answers of hand-overs from another connection's catalog of the same
 * library, such as a Mac's catalog of a share handed to its Prism Host; see `services/hand-over/`.
 */
export interface CatalogHandOverAPI {
  /**
   * Adopts the details another connection's catalog handed over of `photos`, as their files are
   * now, where it had the same files; see `adoptHandedOverFiles`. The caller keeps each adopted
   * photo's thumbnail under the key its file has here. The rest are read as any photo is.
   */
  adoptHandedOver: (photos: PhotoFile[]) => HandOverAdoption;
  /** Keeps a page of a hand-over; see `keepHandOverPage`. */
  keepHandOverPage: (page: HandOverPageToKeep) => KeptPage;
  /** How far the library's last hand-over got, so its sender carries on where it stopped. */
  handOverState: () => CatalogHandOverState;
  /**
   * Drops the hand-overs whose last page came a month ago, with the files they left waiting.
   * Returns how many of the library's handed-over files still wait, so a caller that keeps their
   * thumbnails can drop them all once none does.
   */
  pruneHandOvers: () => number;
}

/** The methods the writer's thread sends to its hand-over writer rather than to the writer. */
export const HAND_OVER_METHODS: ReadonlySet<string> = new Set<keyof CatalogHandOverAPI>([
  'adoptHandedOver',
  'handOverState',
  'keepHandOverPage',
  'pruneHandOvers',
]);

/** What a hand-over writer works through: the catalog's writer and its connection. */
export interface HandOverWriterSources {
  db: CatalogDatabase;
  library: number;
  /** Applies writes as the catalog's writer does, reporting them; `null` if there were none. */
  write: (writes: CatalogWrite[]) => WriteResult | null;
}

/** The hand-over writer of a library's catalog, on its writer's connection. */
export function handOverWriter(sources: HandOverWriterSources): CatalogHandOverAPI {
  const { db, library, write } = sources;
  return {
    adoptHandedOver(photos) {
      // Most libraries never take a hand-over, so the details reader's every batch asks first.
      if (photos.length === 0 || !hasHandedOverFiles(db, library)) {
        return NOTHING_ADOPTED;
      }
      const result = write([{ kind: 'adoptHandedOver', photos }]);
      return result
        ? { adopted: result.adopted, leftThumbnails: result.leftThumbnails }
        : NOTHING_ADOPTED;
    },
    handOverState: () => handOverState(db, library),
    keepHandOverPage: (page) =>
      transaction(db, () => keepHandOverPage(db, library, page, Date.now())),
    pruneHandOvers() {
      transaction(db, () => pruneHandOvers(db, Date.now()));
      return countHandedOverFiles(db, library);
    },
  };
}
