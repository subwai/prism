import { readyThumbnail } from '#photos/worker/on-screen/cached-thumbnails';
import { readTile } from '#photos/worker/on-screen/read-tile';
import { LatestScreenContents } from '#photos/worker/on-screen/screen-contents';
import {
  askWindowForStillImage,
  rejectIcons,
  StillImageNeededError,
} from '#photos/worker/on-screen/still-images';
import { ThumbnailsAhead } from '#photos/worker/on-screen/thumbnails-ahead';
import type { LibraryViews } from '#photos/worker/views/library-views';
import { type CurrentPriority, type PhotoLibrary, ShareOfflineError } from '@prism/library';
import {
  type DecodeSlot,
  generateThumbnail,
  hasThumbnail,
  heifThumbnail,
  listedThumbnailKey,
  mediaKind,
  type StillImageReader,
  systemRendersVideo,
  type ThumbnailCache,
  thumbnailKey,
  type ThumbnailSource,
} from '@prism/media';
import {
  debug,
  errorMessage,
  isHeif,
  type ScreenContents,
  type ThumbnailResult,
  type ThumbnailUpdate,
} from '@prism/shared';

const log = debug('worker:thumbnails');

export interface WindowWorkSources {
  library: PhotoLibrary;
  views: LibraryViews;
  cache: ThumbnailCache;
  /** Reads video still images from the system; the window takes the ones it cannot. */
  stillImage: StillImageReader | undefined;
  /** Sends the window a thumbnail that was made, or that could not be made. */
  sendThumbnail: (update: ThumbnailUpdate) => void;
  /** Generates a cached thumbnail; overridden in unit tests to avoid real image decoding. */
  generateThumbnail?: typeof generateThumbnail;
  /** Reads a folder's tile into the catalog; overridden in unit tests to observe scheduling. */
  readTile?: typeof readTile;
}

/**
 * The disk work for what the window has on screen: the thumbnails of the entries it shows and
 * of those ahead of its scroll, and the tiles of the folders it shows. All of it runs in the
 * library's scheduler, ordered by what is on screen.
 */
export class WindowWork {
  /** What the window has on screen, which sets the priority of the work below. */
  readonly #screen = new LatestScreenContents();
  readonly #ahead: ThumbnailsAhead;
  /** Folders whose tiles were read this session, which are kept current after that. */
  readonly #tilesRead = new Set<string>();

  constructor(private readonly sources: WindowWorkSources) {
    const { library, views } = sources;
    this.#ahead = new ThumbnailsAhead({
      makeThumbnail: (entryId, key, priority) => this.#makeThumbnail(entryId, key, priority),
      root: library.root,
      screen: this.#screen,
      signal: library.signal,
      viewFiles: (viewId, start, end, limit) =>
        library.catalog.call('viewFiles', viewId, start, end, limit),
    });
    // When a view on screen changes, as its folders are read, its thumbnails are planned again.
    views.onNewVersion(({ viewId }) => {
      if (this.#screen.views.some((rows) => rows.viewId === viewId)) {
        this.#ahead.viewChanged(viewId);
        this.sources.library.scheduler.reschedule();
      }
    });
  }

  #planThumbnailsAhead() {
    this.#ahead.plan();
    this.sources.library.scheduler.reschedule();
  }

  /**
   * Where the image for a thumbnail comes from:
   * - a video's still from the system if it can render one, and from the window otherwise;
   * - a HEIF photo's from the system's conversion, the same one the viewer shows;
   * - every other photo is decoded by sharp itself, so there is no reader.
   */
  #readerFor(source: ThumbnailSource): StillImageReader | undefined {
    const { stillImage } = this.sources;
    if (mediaKind(source.file) !== 'video') {
      return isHeif(source.file) ? heifThumbnail : undefined;
    }
    return stillImage && systemRendersVideo(source.file)
      ? rejectIcons(stillImage)
      : askWindowForStillImage;
  }

  /**
   * Makes the thumbnail of the photo or video `entryId` when its turn comes, and resolves with
   * the result.
   * - `key` is the thumbnail's key as named from what the catalog has, without looking at the
   *   disk. If it is cached under that key, the window loads it itself and nothing is made.
   * - Otherwise the file is looked at only when its turn comes, so a share busy with reads keeps
   *   nothing else waiting. It may turn out to be cached then.
   * - Others asking for the same thumbnail meanwhile share the job. The window is sent the result
   *   whoever asked, because it keeps the results for the entries it shows.
   */
  async #makeThumbnail(
    entryId: string,
    key: string | null,
    priority: CurrentPriority,
  ): Promise<ThumbnailResult> {
    const { cache, library } = this.sources;
    if (key && (await hasThumbnail(cache, key).catch(() => false))) {
      return readyThumbnail(key);
    }
    log('%s waits for its turn', entryId);
    const job = key ?? `entry ${entryId}`;
    return library.scheduler.run('thumbnail', job, priority, async (signal, jobPriority) => {
      log('%s is being made', entryId);
      // A photo already read is decoded even once nothing wants it, so the read is not wasted.
      // It then counts as work ahead of the scroll, which leaves a decode free for what the
      // window shows.
      const decodeSlot: DecodeSlot = (decode) =>
        library.scheduler.run('decode', job, () => jobPriority() ?? 'ahead', decode);
      const result = await this.#generate(entryId, signal, decodeSlot).catch(
        async (error: unknown): Promise<ThumbnailResult> => {
          // Made once the share is back, rather than reported as failed.
          if (await library.share.failedOffline(error)) {
            throw new ShareOfflineError();
          }
          return error instanceof StillImageNeededError
            ? { status: 'still-image-needed' as const }
            : { message: errorMessage(error), status: 'failed' as const };
        },
      );
      log('%s: %s', entryId, result.status);
      this.sources.sendThumbnail({ entryId, ...result });
      return result;
    });
  }

  /**
   * Makes the thumbnail of `entryId` unless it is cached, decoding it in `decodeSlot`. If the
   * photo's edits changed while it was made, as they are read just after a photo is first listed,
   * it is made again: the window skips one that shows the edits before.
   */
  async #generate(
    entryId: string,
    signal: AbortSignal,
    decodeSlot: DecodeSlot,
  ): Promise<ThumbnailResult> {
    const { cache, library } = this.sources;
    const source = await library.openMediaFile(entryId);
    // A still image the window stored earlier is cached like any other, so it is found first.
    const made = thumbnailKey(source, mediaKind(source.file) === 'video');
    if (!(await hasThumbnail(cache, made))) {
      const generate = this.sources.generateThumbnail ?? generateThumbnail;
      await generate(cache, {
        decodeSlot,
        key: made,
        signal,
        source,
        stillImage: this.#readerFor(source),
      });
      const edits = await library.adjustmentsOf(entryId);
      if (edits?.hash !== source.adjustments?.hash) {
        return this.#generate(entryId, signal, decodeSlot);
      }
    }
    return readyThumbnail(made, source.adjustments?.hash);
  }

  /**
   * Makes the thumbnail of a photo or video on screen, unless it is cached. Its priority is
   * visible while the window shows it. If it is dropped first, it is made when it is on screen
   * again.
   */
  #makeShownThumbnail(entryId: string): void {
    const { library } = this.sources;
    const make = async () => {
      const listed = await library.listedFile(entryId);
      const key = listed ? listedThumbnailKey(listed, mediaKind(entryId) === 'video') : null;
      await this.#makeThumbnail(entryId, key, this.#screen.thumbnailPriority(entryId));
    };
    if (mediaKind(entryId)) {
      make().catch(() => null);
    }
  }

  /**
   * Takes what the window has on screen now. Work for what it no longer shows is dropped by the
   * scheduler, the thumbnails of entries newly on screen are made, the tiles on screen are read,
   * and thumbnails ahead of the scroll are planned again.
   */
  updateScreen(contents: ScreenContents): void {
    for (const entryId of this.#screen.update(contents)) {
      this.#makeShownThumbnail(entryId);
    }
    for (const directoryId of contents.foldersToRead) {
      this.#readTile(directoryId);
    }
    this.#planThumbnailsAhead();
  }

  /**
   * Reads the tile of a folder on screen, once a session, at visible priority while it is on
   * screen. The folders the read opens carry on in the background once it is not.
   * - Asked again while its read waits or runs, it joins that read.
   * - A tile that was not read, because it left the screen first or the read failed, is read
   *   when it is on screen again.
   */
  #readTile(directoryId: string) {
    const { library } = this.sources;
    if (this.#tilesRead.has(directoryId)) {
      return;
    }
    const priority = this.#screen.tilePriority(directoryId);
    const loadTile = this.sources.readTile ?? readTile;
    library.scheduler
      .run('tile', directoryId, priority, () => {
        library.signal.throwIfAborted();
        return loadTile(
          {
            catalog: library.catalog,
            indexer: library.indexer,
            priority: () => priority() ?? 'background',
          },
          directoryId,
        );
      })
      .then(() => this.#tilesRead.add(directoryId))
      .catch(() => null);
  }

  /**
   * Finds or makes again the thumbnails of the entries on screen among `entryIds`, whose
   * contents changed. It is called once the catalog has them as they are now and the window has
   * dropped the old thumbnails.
   */
  remakeStaleThumbnails(entryIds: string[]): void {
    for (const entryId of entryIds.filter((id) => this.#screen.shown.has(id))) {
      this.#makeShownThumbnail(entryId);
    }
  }

  /** Reads tiles again, and finds and plans thumbnails afresh, as after a refresh. */
  startOver(): void {
    this.#tilesRead.clear();
    this.#ahead.startOver();
    for (const entryId of this.#screen.shown) {
      this.#makeShownThumbnail(entryId);
    }
  }
}
