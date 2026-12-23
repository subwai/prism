import type { CatalogLookupConnection } from '#database/open';
import { AllThumbnailsPass } from '#library/thumbnails/all-thumbnails-pass';
import { ThumbnailMaker, type ThumbnailMakerOptions } from '#library/thumbnails/thumbnail-maker';
import { readMediaEntriesPage } from '#repositories/catalog-entries';
import type { PackedThumbnailStore } from '@prism/media';
import type { HostActivity } from '@prism/sync';

/** How many photos and videos are looked at together for missing thumbnails: 1–2 ms of work. */
const ENTRIES_PER_PAGE = 256;

/** The thumbnails a host has stored. */
export interface StoredThumbnails {
  /** How much disk space they take. */
  bytes: number;
  count: number;
}

/** What the host's thumbnails work with. */
export interface HostThumbnailsOptions {
  ffmpeg?: ThumbnailMakerOptions['ffmpeg'];
  library: ThumbnailMakerOptions['library'];
  lookupDb: CatalogLookupConnection;
  /** Called as thumbnails are stored or cleared, and as making them all starts or stops. */
  onChanged: () => void;
  store: PackedThumbnailStore;
  /** See `AllThumbnailsPassOptions`. */
  whenDetailsRead: () => Promise<void>;
}

/**
 * The host's thumbnails: the stored ones, the maker that adds to them when a client shows a photo,
 * and the pass that makes them all, if the host is set to.
 */
export class HostThumbnails {
  readonly maker: ThumbnailMaker;
  readonly store: PackedThumbnailStore;
  readonly #allThumbnails: AllThumbnailsPass;
  readonly #onChanged: () => void;

  constructor(options: HostThumbnailsOptions) {
    const { ffmpeg, library, lookupDb, onChanged, store, whenDetailsRead } = options;
    this.store = store;
    this.#onChanged = onChanged;
    this.maker = new ThumbnailMaker({
      ffmpeg,
      library,
      onThumbnailPacked: onChanged,
      packedStore: store,
    });
    this.#allThumbnails = new AllThumbnailsPass({
      maker: this.maker,
      onMakingChanged: onChanged,
      packedStore: store,
      readPage: (position) => readMediaEntriesPage(lookupDb, { limit: ENTRIES_PER_PAGE, position }),
      signal: library.signal,
      whenDetailsRead,
    });
  }

  /** Sets whether every thumbnail is made in the background, or only those clients show. */
  setMakeAll(makeAll: boolean): void {
    this.#allThumbnails.setEnabled(makeAll);
  }

  /** Tells the pass that makes them all that the catalog changed. */
  catalogChanged(): void {
    this.#allThumbnails.wake();
  }

  /**
   * Deletes the stored thumbnails. They are made again as clients show them, or at once if the
   * host is set to make them all. Clients keep their own copies.
   */
  async clear(): Promise<void> {
    await this.store.clear();
    this.#allThumbnails.startOver();
    this.#onChanged();
  }

  stored(): StoredThumbnails {
    const { count, totalBytes } = this.store.stats();
    return { bytes: totalBytes, count };
  }

  /**
   * How far making every thumbnail has come, of one for each photo and video in `details`, or
   * `null` while it isn't making them. Stored thumbnails of files that are gone count too, so it
   * is an estimate, and never goes past the total.
   */
  progress(details: HostActivity['details']): HostActivity['packedThumbnails'] {
    if (!this.#allThumbnails.isMaking) {
      return null;
    }
    const { count } = this.stored();
    const total = details?.photos ?? count;
    return { built: Math.min(count, total), total };
  }
}
