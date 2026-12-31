import { decodeImage } from '#data/media/decode-image';
import { originalKey, previewKey, withEditsShownBefore } from '#data/media/original-query-keys';
import { previewURL, versionQuery } from '#data/media/previews';
import { RequestQueue } from '#data/media/request-queue';
import { captureOpeningStillImage, captureStillImage } from '#data/media/video-still-images';
import { isQueryAbout } from '#data/session/queries';
import type { PhotoEntry, PhotosAPI, ThumbnailResult, ThumbnailUpdate } from '@prism/shared';
import { type QueryClient, queryOptions } from '@tanstack/react-query';
import { LRUCache } from 'lru-cache';

// A few dozen are plenty for browsing back and forth.
const MAX_OPENING_STILL_IMAGES = 32;
// Thumbnail results that no tile reads any more are kept, so a tile scrolled back to shows its
// thumbnail at once. This many at most, whatever the library's size: about 1-2 MB, as each is a
// path and a URL.
const MAX_KEPT_RESULTS = 10_000;

/** Options for `MediaCache` (used in tests to inject a small cap or fake still capture). */
export interface MediaCacheOptions {
  /** Captures a video still image when the system thumbnailer cannot. */
  captureStillImage?: typeof captureStillImage;
  /** Maximum thumbnail results kept once no tile reads them. */
  maxKeptResults?: number;
}

/** Thumbnails and originals: what the session has read of each photo's and video's contents. */
export class MediaCache {
  private readonly captureVideoStillImage: typeof captureStillImage;
  private readonly maxKeptResults: number;
  private readonly originals: RequestQueue;
  /** How often each entry's contents changed on disk, so its original's URL changes too. */
  private readonly revisions = new Map<string, number>();
  /** Whether the share was offline at the worker's last report. */
  private wasShareOffline = false;
  /** Object URLs of video opening still images; dropped or replaced URLs are revoked. */
  private readonly openingStillImages = new LRUCache<string, string>({
    dispose: (url) => URL.revokeObjectURL(url),
    max: MAX_OPENING_STILL_IMAGES,
  });
  /** Raised by each refresh, so cached thumbnails' URLs change and they are read again. */
  private generation = 0;
  /** Worker thumbnail results for on-screen or read entries, oldest first (kept while read). */
  private readonly results = new Map<string, ThumbnailResult>();
  /** What reads the generation. */
  private readonly listeners = new Set<() => void>();
  /** The listeners for each entry's thumbnail result: the tiles and pages mounted. */
  private readonly readers = new Map<string, Set<() => void>>();

  constructor(
    private readonly api: PhotosAPI,
    private readonly queries: QueryClient,
    private readonly isOnScreen: (entryId: string) => boolean,
    options: MediaCacheOptions = {},
  ) {
    this.captureVideoStillImage = options.captureStillImage ?? captureStillImage;
    this.maxKeptResults = options.maxKeptResults ?? MAX_KEPT_RESULTS;
    // Originals run only while on screen so scrolled-past reader pages do not block the current one.
    this.originals = new RequestQueue(4, isOnScreen);
  }

  /**
   * Calls `listener` as a refresh has cached thumbnails read again, see `cachedThumbnailURL`;
   * returns the unsubscribe function.
   */
  subscribe = (listener: () => void) => {
    this.listeners.add(listener);
    return () => {
      this.listeners.delete(listener);
    };
  };

  /**
   * Calls `listener` when the thumbnail result for `entryId` changes, and returns the unsubscribe
   * function. While anything listens, results for the entry are kept even when it is off screen.
   * That matters for a tile rendered just off screen whose cached thumbnail was missing: the
   * worker sends the thumbnail it makes ahead of the scroll only once, and not again when the
   * tile comes on screen, because by then it is cached.
   */
  subscribeThumbnail(entryId: string, listener: () => void) {
    const readers = this.readers.get(entryId) ?? new Set();
    readers.add(listener);
    this.readers.set(entryId, readers);
    return () => {
      readers.delete(listener);
      if (readers.size === 0) {
        this.readers.delete(entryId);
      }
    };
  }

  private notifyReaders(entryId: string) {
    for (const reader of this.readers.get(entryId) ?? []) {
      reader();
    }
  }

  getGeneration = () => this.generation;

  /**
   * The worker's last result for the thumbnail of `entryId`, if it sent one since the entry was
   * on screen or a tile read it.
   */
  thumbnailResult(entryId: string): ThumbnailResult | undefined {
    return this.results.get(entryId);
  }

  /**
   * Takes a thumbnail update from the worker. For a video the system cannot thumbnail, it takes
   * a still image here, once the video is on screen.
   *
   * An update nothing reads is dropped, as most made ahead of the scroll are: the thumbnail was
   * made, and its cached copy shows once a tile asks for it. Of the results no tile reads any
   * more, only the latest `MAX_KEPT_RESULTS` are kept, whatever the library's size.
   */
  async receiveThumbnail(update: ThumbnailUpdate) {
    const { entryId } = update;
    const onScreen = this.isOnScreen(entryId);
    if (
      update.status === 'still-image-needed' ? !onScreen : !onScreen && !this.readers.has(entryId)
    ) {
      return;
    }
    const result =
      update.status === 'still-image-needed'
        ? await this.captureThumbnail(entryId).catch((error: unknown): ThumbnailResult => ({
            message: String(error),
            status: 'failed',
          }))
        : update;
    // Deleted and set again, so it moves to the end as the newest.
    this.results.delete(entryId);
    this.results.set(entryId, result);
    this.trimResults();
    this.notifyReaders(entryId);
  }

  /** Drops the oldest results that no tile reads, past `maxKeptResults`. */
  private trimResults() {
    for (const entryId of this.results.keys()) {
      if (this.results.size <= this.maxKeptResults) {
        break;
      }
      if (!this.readers.has(entryId)) {
        this.results.delete(entryId);
      }
    }
  }

  /** Lets originals waiting for `entryId` go ahead, now that it is on screen again. */
  wake(entryId: string) {
    this.originals.wake(entryId);
  }

  /**
   * A still image taken here, for a video the system's thumbnailer cannot read, cached for good.
   */
  private async captureThumbnail(entryId: string): Promise<ThumbnailResult> {
    const image = await this.captureVideoStillImage(await this.originalURL({ id: entryId }));
    return this.api.storeThumbnail({ entryId, image });
  }

  private async originalURL(entry: Pick<PhotoEntry, 'adjustmentsHash' | 'id'>, isUnedited = false) {
    const query = versionQuery(entry, { isUnedited, revision: this.revisions.get(entry.id) });
    const url = await this.api.getOriginalURL(entry.id);
    return query.size > 0 ? `${url}?${query.toString()}` : url;
  }

  /**
   * The original's URL, `null` if it is unavailable. Settles once a photo has decoded, or a video's
   * opening still image has, so a viewer suspended on it can keep the previous one on screen until
   * then. With `isUnedited`, a photo is as it was before the edits made to it in Lightroom.
   */
  originalQuery(entry: PhotoEntry, isUnedited = false) {
    return queryOptions({
      placeholderData: withEditsShownBefore(entry),
      queryFn: ({ signal }) =>
        this.originals.run(
          entry.id,
          async () => {
            try {
              const url = await this.originalURL(entry, isUnedited);
              await (entry.kind === 'video'
                ? this.captureOpening(entry.id, url)
                : decodeImage(url, signal));
              return url;
            } catch {
              return null;
            }
          },
          signal,
        ),
      queryKey: originalKey(entry, isUnedited),
    });
  }

  /**
   * Screen-sized preview URL for a photo that `showsPreviewFirst`, `null` if it cannot be decoded.
   * Settles once the preview has decoded so stepping through photos is fast and upgrading to the
   * full original on zoom never flashes blank. `isUnedited` is as for `originalQuery`.
   */
  previewQuery(sessionId: string, entry: PhotoEntry, isUnedited = false) {
    return queryOptions({
      placeholderData: withEditsShownBefore(entry),
      queryFn: ({ signal }) =>
        this.originals.run(
          entry.id,
          async () => {
            try {
              const revision = this.revisions.get(entry.id);
              const url = previewURL(sessionId, entry, { isUnedited, revision });
              await decodeImage(url, signal);
              return url;
            } catch {
              return null;
            }
          },
          signal,
        ),
      queryKey: previewKey(entry, isUnedited),
    });
  }

  /**
   * Once the share or host is back online, reads again the originals and previews that could not
   * be read while it was gone: those on screen at once, the rest when next shown. Only entries
   * still cached are touched, once per reconnect, so this costs at most what the cache holds.
   */
  followShareOffline(isOffline: boolean) {
    if (this.wasShareOffline && !isOffline) {
      this.queries
        .invalidateQueries({
          predicate: ({ queryKey, state }) =>
            (queryKey[0] === 'original' || queryKey[0] === 'preview') && state.data === null,
        })
        .catch(() => null);
    }
    this.wasShareOffline = isOffline;
  }

  /** A video that cannot be read here still plays, or fails, in the viewer, which says so. */
  private async captureOpening(entryId: string, url: string) {
    const stillImage = await captureOpeningStillImage(url).catch(() => null);
    if (stillImage) {
      const stillImageURL = URL.createObjectURL(stillImage);
      // Decoded before the viewer switches, as a photo is, so the new video's poster paints in
      // its first frame instead of leaving the viewer empty for one.
      await decodeImage(stillImageURL).catch(() => null);
      this.openingStillImages.set(entryId, stillImageURL);
    }
  }

  /** The still image a video starts on, once its original has loaded, to show until it plays. */
  peekOpeningStillImage(entryId: string) {
    return this.openingStillImages.peek(entryId);
  }

  /**
   * Forgets what was read of entries whose files changed, so they are read again. The old ones
   * show until then.
   */
  forgetContents(entryIds: string[]) {
    if (entryIds.length === 0) {
      return;
    }
    for (const entryId of entryIds) {
      this.revisions.set(entryId, (this.revisions.get(entryId) ?? 0) + 1);
      this.openingStillImages.delete(entryId);
      // The worker sends the new thumbnail, since the entry is still on screen.
      this.results.delete(entryId);
      this.notifyReaders(entryId);
    }
    const ids = new Set(entryIds);
    this.queries
      .invalidateQueries({
        predicate: ({ queryKey }) => isQueryAbout(queryKey, ['original', 'preview'], ids),
      })
      .catch(() => null);
  }

  clear() {
    this.openingStillImages.clear();
    // Results start again from nothing, rather than showing the old ones meanwhile: after a
    // reset, the last result names a file that is gone, and an image of it stays broken once it
    // fails to load.
    this.results.clear();
    this.generation += 1;
    for (const listener of this.listeners) {
      listener();
    }
    for (const entryId of this.readers.keys()) {
      this.notifyReaders(entryId);
    }
  }
}
