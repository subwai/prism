import { type BatchTiming, nextBatchSize, PHOTOS_READ_TOGETHER } from '#details/details-batch-size';
import { lookAtPhotoFile } from '#disk/media-file';
import { filesOwnFailures, type Share } from '#disk/share/share';
import type { CarryThumbnail } from '#edits/rating';
import type { Scheduler } from '#scheduler/scheduler';
import type { AdoptedPhoto, Catalog, PhotoFile, ReadDetails, UnreadPhoto } from '@prism/catalog';
import { listedThumbnailKey, mediaKind, readExif } from '@prism/media';
import { runAFewAtATime } from '@prism/shared';
import { fileOfEntry } from '@prism/shared/entry-files';

// A file's inode is its number on its disk, which a rename or move keeps.

export interface DetailsReaderSources {
  root: string;
  catalog: Catalog;
  signal: AbortSignal;
  /**
   * Orders every read of the disk. Photos' details are read in the background, waiting for the
   * thumbnails and originals the window wants, and at `ahead` priority while a view needs them.
   */
  scheduler: Scheduler;
  /**
   * Whether the library's folder can be reached, which decides whether a failure is the file's own.
   */
  share: Share;
  /**
   * Keeps the thumbnail a hand-over brought for a photo under the key its file has here, so it
   * isn't made again.
   */
  carryThumbnail: CarryThumbnail;
}

/** When the catalog was last asked for photos to read, and how many it gave. */
interface LastAsk {
  atMs: number;
  photos: number;
}

/**
 * The photo's file as its folder's read listed it, or `null` if that read could not look at it.
 * The catalog finds details it kept, or was handed over, of the same file by these values.
 */
export function fileAsListed(root: string, photo: UnreadPhoto): PhotoFile | null {
  const { id, size, modifiedMs } = photo;
  if (size === null || modifiedMs === null) {
    return null;
  }
  return { file: fileOfEntry(root, id), id, inode: photo.inode ?? '0', modifiedMs, size };
}

/**
 * Reads the details of `photo` from its file in `root`. They are stored against the file as its
 * folder's read listed it, so the file is not looked at first: a look is a trip across a network
 * share, and the share's speed limits how fast photos are read. Only a file that read could not
 * look at is looked at now.
 *
 * A file changed after its folder was read has the details of its new contents stored against its
 * old size and time. The next read of its folder lists the new size or time, which marks its
 * details unread, so it is read again: on launch for a folder whose times moved, at once for a
 * change the watcher sees, and at the weekly full read otherwise.
 */
export async function readDetailsFromDisk(root: string, photo: UnreadPhoto): Promise<ReadDetails> {
  const file = fileAsListed(root, photo) ?? (await lookAtPhotoFile(root, photo.id));
  return { ...file, exif: await readExif(file.file) };
}

/**
 * Reads photos' details into the catalog, every photo once, so filters and the sort by date
 * taken cover the whole library.
 * - The details come from what the catalog kept of the same file before, such as from a removed
 *   row or another library holding it, and otherwise from the file itself.
 * - Photos on screen go first, then the rest of the view used last, in its order, if its sort,
 *   filters or search read details, then the rest of the library, folder by folder.
 * - It reads gently until a view needs the details.
 * - Photos whose files change are read again, and so are those that could not be read.
 * - What it read, or could not read, stays in the catalog, so a later session carries on where
 *   this one stopped.
 *
 * Each photo is one job of the scheduler, from its file to its details in the catalog, so a slow
 * file holds up only its own slot. Reading photos a slice at a time, each slice waiting for its
 * slowest file, read 56 photos a second on the share where reading them one by one read 68–71.
 */
export class DetailsReader {
  private urgent = false;
  private woken = Promise.withResolvers<null>();
  private started = false;
  /** Photos taken from the catalog that wait for their turn to start. */
  #waiting: UnreadPhoto[] = [];
  /**
   * The entries of the photos being read. The catalog lists them as unread until their details
   * are stored, so they are left out when it is asked for more.
   */
  readonly #reading = new Set<number>();
  #lastAsk: LastAsk | null = null;

  constructor(private readonly sources: DetailsReaderSources) {}

  /** Starts reading, once. */
  start(): void {
    if (this.started) {
      return;
    }
    this.started = true;
    // Closing wakes an idle run, so it sees the abort and stops.
    this.sources.signal.addEventListener('abort', () => this.wake(), { once: true });
    this.run().catch(() => null);
  }

  /** Wakes the reader, because a folder read or a change may have added photos to read. */
  wake(): void {
    this.woken.resolve(null);
  }

  /** Sets whether a view needs photos' details now, which reads them at full speed. */
  setUrgent(urgent: boolean): void {
    this.urgent = urgent;
    this.wake();
  }

  /**
   * Reads photos until none are left, then waits to be woken. The scheduler is handed at most
   * `PHOTOS_READ_TOGETHER` at a time: it looks through every waiting job each time one finishes.
   */
  private async run() {
    while (!this.sources.signal.aborted) {
      this.woken = Promise.withResolvers();
      await runAFewAtATime({
        limit: PHOTOS_READ_TOGETHER,
        run: (photo) => this.#readPhoto(photo),
        takeNext: () => this.#takeNextPhoto(),
      });
      // A reader woken after a wait starts again from the smallest batch.
      this.#lastAsk = null;
      await this.woken.promise;
    }
  }

  /** The priority of reading details now: `ahead` while a view needs them, and gently otherwise. */
  private readonly priority = () => {
    if (this.sources.signal.aborted) {
      return null;
    }
    return this.urgent ? 'ahead' : 'background';
  };

  /** The next photo to read, or `null` once there is none, asking the catalog for more. */
  async #takeNextPhoto(): Promise<UnreadPhoto | null> {
    if (this.#waiting.length === 0) {
      this.#waiting = await this.#photosToRead();
    }
    const photo = this.#waiting.shift();
    if (!photo || this.sources.signal.aborted) {
      return null;
    }
    this.#reading.add(photo.entry);
    return photo;
  }

  /**
   * The next photos whose details must be read from their files, about a second's worth, or none
   * if every photo is read or being read. The catalog fills in the details it kept of the rest.
   */
  async #photosToRead(): Promise<UnreadPhoto[]> {
    const { catalog, signal } = this.sources;
    while (!signal.aborted) {
      const wanted = nextBatchSize(this.#lastBatch());
      const listed = await catalog
        .call('photosToRead', wanted + this.#reading.size)
        .catch((): UnreadPhoto[] => []);
      const photos = listed.filter((photo) => !this.#reading.has(photo.entry));
      this.#lastAsk = { atMs: performance.now(), photos: photos.length };
      if (photos.length === 0) {
        // Drops hand-overs that went quiet a month ago, as nothing else on a Mac would. In the
        // background, so the reader goes idle at once.
        catalog.call('pruneHandOvers').catch(() => null);
        return [];
      }
      const toRead = await this.#detailsToRead(photos);
      if (toRead.length > 0) {
        return toRead;
      }
    }
    return [];
  }

  /** How the last batch went: its photos, and the time since it was asked for. */
  #lastBatch(): BatchTiming | null {
    const last = this.#lastAsk;
    return last && { ms: performance.now() - last.atMs, photos: last.photos };
  }

  /**
   * Of `photos`, those whose details must be read from the file. The catalog takes the rest from
   * what it was handed over of the same files by another connection, such as Prism Host's
   * catalog of this library, or reuses the details it kept of them, as from a removed row or
   * another library holding the same file, found by the file as its folder's read listed it.
   */
  async #detailsToRead(photos: UnreadPhoto[]): Promise<UnreadPhoto[]> {
    const { catalog, root } = this.sources;
    const listed = photos.map((photo) => fileAsListed(root, photo));
    const known = listed.filter((file) => file !== null);
    // The thumbnails of photos it didn't adopt stay: on a Mac they are the host library's own.
    const { adopted } = await catalog
      .call('adoptHandedOver', known)
      .catch(() => ({ adopted: [] as AdoptedPhoto[] }));
    this.#carryAdoptedThumbnails(adopted, known);
    const adoptedIds = new Set(adopted.map(({ id }) => id));
    const rest = known.filter(({ id }) => !adoptedIds.has(id));
    const toRead = new Set(
      await catalog.call('reuseDetails', rest).catch(() => rest.map(({ id }) => id)),
    );
    return photos.filter((photo, index) => !listed[index] || toRead.has(photo.id));
  }

  /**
   * Keeps each thumbnail a hand-over brought under the key of its file as listed here, in the
   * background: a thumbnail that doesn't carry over is made again when it is shown.
   */
  #carryAdoptedThumbnails(adopted: AdoptedPhoto[], files: PhotoFile[]) {
    const byId = new Map(files.map((file) => [file.id, file]));
    for (const { id, thumbnailKey } of adopted) {
      const file = byId.get(id);
      if (thumbnailKey !== null && file) {
        const to = listedThumbnailKey(file, mediaKind(id) === 'video');
        this.sources.carryThumbnail({ from: thumbnailKey, to }).catch(() => null);
      }
    }
  }

  /**
   * Reads `photo`'s details from its file into the catalog, as one job of the scheduler. A photo
   * whose job is dropped because the library closes is left for the next session.
   */
  async #readPhoto(photo: UnreadPhoto): Promise<void> {
    const { catalog, root, scheduler, signal } = this.sources;
    try {
      const details = await scheduler.run('details', photo.id, this.priority, () =>
        readDetailsFromDisk(root, photo),
      );
      catalog.write({ details: [details], kind: 'storeDetails' });
    } catch (error) {
      if (!signal.aborted) {
        await this.#recordFailure(photo, error);
      }
    } finally {
      this.#reading.delete(photo.entry);
    }
  }

  /**
   * Records that `photo`'s details could not be read. A failure the catalog records as
   * unreadable counts as done until the file changes. Any other, such as a failure because the
   * share went offline, skips the photo for this session, to be tried again in the next.
   */
  async #recordFailure(photo: UnreadPhoto, error: unknown) {
    const { catalog, share } = this.sources;
    const [isFilesOwn] = await filesOwnFailures(share, [{ error }]);
    if (isFilesOwn) {
      const { id, modifiedMs, size } = photo;
      catalog.write({ files: [{ id, modifiedMs, size }], kind: 'markUnreadable' });
    } else {
      await catalog.call('skip', [photo.entry]).catch(() => null);
    }
  }
}
