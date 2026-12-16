import { type CatalogDatabase, transaction } from '#database/catalog-database';
import { hasHandedOverFiles } from '#repositories/handed-over-files';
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

/**
 * What the writer's thread answers of hand-overs from another connection's catalog of the same
 * library, such as a Mac's catalog of a share handed to its Prism Host; see `services/hand-over/`.
 */
export interface CatalogHandOverAPI {
  /**
   * Adopts the details another connection's catalog handed over of `photos`, as their files are
   * now, where it had the same files; see `adoptHandedOverFiles`. Returns the photos it adopted,
   * with the keys their handed-over thumbnails wait under, for the caller to keep them under the
   * keys the files have here. The rest are read as any photo is.
   */
  adoptHandedOver: (photos: PhotoFile[]) => AdoptedPhoto[];
  /** Keeps a page of a hand-over; see `keepHandOverPage`. */
  keepHandOverPage: (page: HandOverPageToKeep) => KeptPage;
  /** How far the library's last hand-over got, so its sender carries on where it stopped. */
  handOverState: () => CatalogHandOverState;
}

/** The methods the writer's thread sends to its hand-over writer rather than to the writer. */
export const HAND_OVER_METHODS: ReadonlySet<string> = new Set<keyof CatalogHandOverAPI>([
  'adoptHandedOver',
  'handOverState',
  'keepHandOverPage',
]);

/** What a hand-over writer works through: the catalog's writer and its connection. */
export interface HandOverWriterSources {
  db: CatalogDatabase;
  library: number;
  /** Whether the catalog is open read-only, as a newer build's is; then nothing is pruned. */
  readOnly: boolean;
  /** Applies writes as the catalog's writer does, reporting them; `null` if there were none. */
  write: (writes: CatalogWrite[]) => WriteResult | null;
}

/**
 * The hand-over writer of a library's catalog, on its writer's connection. Hand-overs that went
 * quiet a month ago are dropped as it opens.
 */
export function handOverWriter(sources: HandOverWriterSources): CatalogHandOverAPI {
  const { db, library, write } = sources;
  if (!sources.readOnly) {
    pruneHandOvers(db, Date.now());
  }
  return {
    adoptHandedOver(photos) {
      // Most libraries never take a hand-over, so the details reader's every batch asks first.
      if (photos.length === 0 || !hasHandedOverFiles(db, library)) {
        return [];
      }
      return write([{ kind: 'adoptHandedOver', photos }])?.adopted ?? [];
    },
    handOverState: () => handOverState(db, library),
    keepHandOverPage: (page) =>
      transaction(db, () => keepHandOverPage(db, library, page, Date.now())),
  };
}
