import { entryThumbnailKey, renderVideoThumbnailBytes } from '#library/entry-thumbnail-key';
import type { HandOverIntake } from '#library/hand-over-intake';
import { fileAsListed } from '#library/listed-photo-file';
import type { Catalog, PhotoFile, ReadDetails, UnreadPhoto } from '@prism/catalog';
import { type PhotoLibrary, type Priority, ShareOfflineError } from '@prism/library';
import {
  mediaKind,
  type PackedThumbnailStore,
  readExif,
  readPhotoOnce,
  type VideoStillOptions,
} from '@prism/media';
import { debug, errorMessage, runAFewAtATime } from '@prism/shared';
import { fileOfEntry } from '@prism/shared/entry-files';
import { stat } from 'node:fs/promises';

const log = debug('host:media-pass');
const BACKGROUND_CONCURRENCY = 8;
const BATCH_SIZE = 64;
const OFFLINE_ERROR_CODES = new Set([
  'EAGAIN',
  'EBUSY',
  'ECONNABORTED',
  'ECONNRESET',
  'EHOSTDOWN',
  'EHOSTUNREACH',
  'ENETDOWN',
  'ENETRESET',
  'ENETUNREACH',
  'ENODEV',
  'ENOTCONN',
  'ENXIO',
  'ESTALE',
  'ETIMEDOUT',
]);

/** Options for creating the host's single-pass details + packed thumbnail reader. */
export interface HostMediaPassOptions {
  ffmpeg?: VideoStillOptions;
  /** Adopts what hand-overs from Macs' catalogs brought, before photos are read. */
  handOver: HandOverIntake;
  library: PhotoLibrary;
  onDetailsWritten?: () => void;
  onThumbnailPacked?: () => void;
  packedStore: PackedThumbnailStore;
}

function isOfflineErrorCode(error: unknown): boolean {
  if (error instanceof ShareOfflineError) {
    return true;
  }
  if (typeof error !== 'object' || error === null || !('code' in error)) {
    return false;
  }
  const { code } = error as { code?: unknown };
  return typeof code === 'string' && OFFLINE_ERROR_CODES.has(code);
}

async function resolvePhotoFile(root: string, photo: UnreadPhoto): Promise<PhotoFile> {
  const listed = fileAsListed(root, photo);
  if (listed) {
    return listed;
  }
  const filePath = fileOfEntry(root, photo.id);
  const { ino, mtimeMs, size } = await stat(filePath);
  return { file: filePath, id: photo.id, inode: String(ino), modifiedMs: mtimeMs, size };
}

/**
 * Single-pass background reader for Prism Host: reads each photo once via `readPhotoOnce` to
 * populate both its EXIF catalog details and its packed WebP thumbnail, and reads video ratings
 * plus opening-frame ffmpeg thumbnails without scanning the whole video.
 */
export class HostMediaPass {
  /** Takes hand-overs from Macs' catalogs, whose files this pass adopts as its walk lists them. */
  readonly handOver: HandOverIntake;
  readonly #options: HostMediaPassOptions;
  readonly #reading = new Set<number>();
  #waiting: UnreadPhoto[] = [];
  #woken = Promise.withResolvers<null>();
  #idle = Promise.withResolvers<null>();
  #idleSettled = true;
  #started = false;
  #busy = false;

  constructor(options: HostMediaPassOptions) {
    this.#options = options;
    this.handOver = options.handOver;
    this.#idle.resolve(null);
  }

  /** Starts the background loop once. */
  start(): void {
    if (this.#started) {
      return;
    }
    this.#started = true;
    this.#options.library.signal.addEventListener(
      'abort',
      () => {
        this.#woken.resolve(null);
        if (!this.#idleSettled) {
          this.#idleSettled = true;
          this.#idle.resolve(null);
        }
      },
      { once: true },
    );
    this.#run().catch((error: unknown) => {
      if (!this.#options.library.signal.aborted) {
        log('media pass stopped unexpectedly: %s', errorMessage(error));
      }
    });
  }

  /** Wakes the background loop after a folder walk, watcher change, or share reconnect. */
  wake(): void {
    if (
      this.#started &&
      !this.#options.library.signal.aborted &&
      !this.#busy &&
      this.#idleSettled
    ) {
      this.#idle = Promise.withResolvers<null>();
      this.#idleSettled = false;
    }
    this.#woken.resolve(null);
  }

  /** Resolves once the current background pass has drained all known unread items. */
  async whenIdle(): Promise<void> {
    await this.#idle.promise;
  }

  readonly #priority = (): Priority | null =>
    this.#options.library.signal.aborted ? null : 'background';

  async #run(): Promise<void> {
    const { signal } = this.#options.library;
    while (!signal.aborted) {
      this.#woken = Promise.withResolvers();
      this.#busy = true;
      if (this.#idleSettled) {
        this.#idle = Promise.withResolvers<null>();
        this.#idleSettled = false;
      }
      try {
        await runAFewAtATime({
          limit: BACKGROUND_CONCURRENCY,
          run: (photo) => this.#processEntry(photo),
          takeNext: () => this.#takeNextEntry(),
        });
      } finally {
        this.#busy = false;
        this.#idleSettled = true;
        this.#idle.resolve(null);
      }
      if (!signal.aborted) {
        await this.#woken.promise;
      }
    }
  }

  async #takeNextEntry(): Promise<UnreadPhoto | null> {
    if (this.#waiting.length === 0) {
      this.#waiting = await this.#fetchUnreadBatch();
    }
    const next = this.#waiting.shift();
    if (!next || this.#options.library.signal.aborted) {
      return null;
    }
    this.#reading.add(next.entry);
    return next;
  }

  async #fetchUnreadBatch(): Promise<UnreadPhoto[]> {
    const { library, packedStore } = this.#options;
    const { catalog, root, signal } = library;
    while (!signal.aborted) {
      const listed = await catalog
        .call('photosToRead', BATCH_SIZE + this.#reading.size)
        .catch((): UnreadPhoto[] => []);
      const waiting = listed.filter((photo) => !this.#reading.has(photo.entry));
      if (waiting.length === 0) {
        // In the background, so the pass goes idle as soon as nothing is left to read.
        this.handOver.reclaim().catch(() => null);
        return [];
      }
      const fresh = await this.handOver.withoutHandedOver(waiting);
      if (fresh.length === 0) {
        continue;
      }

      // Only reuse cached EXIF for entries whose thumbnail is already packed; others need one read.
      const reusable: PhotoFile[] = [];
      const reusableIds = new Set<string>();
      for (const photo of fresh) {
        const listedFile = fileAsListed(root, photo);
        const key = entryThumbnailKey(photo);
        if (listedFile && key && packedStore.has(key)) {
          reusable.push(listedFile);
          reusableIds.add(photo.id);
        }
      }
      if (reusable.length === 0) {
        return fresh;
      }

      const unread = new Set(
        await catalog.call('reuseDetails', reusable).catch(() => reusable.map((item) => item.id)),
      );
      if (unread.size < reusable.length) {
        this.#options.onDetailsWritten?.();
      }
      const remaining = fresh.filter((photo) => !reusableIds.has(photo.id) || unread.has(photo.id));
      if (remaining.length > 0) {
        return remaining;
      }
    }
    return [];
  }

  async #processEntry(photo: UnreadPhoto): Promise<void> {
    const { catalog, scheduler, signal } = this.#options.library;
    try {
      const details = await scheduler.run('details', photo.id, this.#priority, (jobSignal) =>
        this.#readEntryOnce(photo, jobSignal),
      );
      catalog.write({ details: [details], kind: 'storeDetails' });
      this.#options.onDetailsWritten?.();
    } catch (error) {
      if (!signal.aborted) {
        await this.#recordFailure(catalog, photo, error);
      }
    } finally {
      this.#reading.delete(photo.entry);
    }
  }

  async #readEntryOnce(photo: UnreadPhoto, signal: AbortSignal): Promise<ReadDetails> {
    const { ffmpeg, library, packedStore } = this.#options;
    const { root, scheduler } = library;
    const file = await resolvePhotoFile(root, photo);
    const kind = mediaKind(photo.id);
    const thumbKey = entryThumbnailKey({
      id: photo.id,
      inode: file.inode,
      modifiedMs: file.modifiedMs,
      size: file.size,
    });

    if (kind === 'image') {
      const decodeSlot = <Value>(decode: () => Promise<Value>): Promise<Value> =>
        scheduler.run(
          'decode',
          `pass:${photo.id}`,
          () => (signal.aborted ? null : 'ahead'),
          decode,
        );
      const result = await readPhotoOnce(file.file, { decodeSlot, signal });
      if (thumbKey && !packedStore.has(thumbKey)) {
        await packedStore.put(thumbKey, result.thumbnail);
        this.#options.onThumbnailPacked?.();
      }
      return { ...file, exif: result.exif };
    }

    const exif = await readExif(file.file);
    if (kind === 'video' && thumbKey && !packedStore.has(thumbKey)) {
      try {
        const bytes = await scheduler.run(
          'decode',
          `pass-video:${photo.id}`,
          () => (signal.aborted ? null : 'ahead'),
          () => renderVideoThumbnailBytes(file.file, signal, ffmpeg),
        );
        await packedStore.put(thumbKey, bytes);
        this.#options.onThumbnailPacked?.();
      } catch (error) {
        if (!signal.aborted) {
          log('video thumbnail skipped for %s: %s', photo.id, errorMessage(error));
        }
      }
    }
    return { ...file, exif };
  }

  async #recordFailure(catalog: Catalog, photo: UnreadPhoto, error: unknown): Promise<void> {
    const isOnline = (await this.#options.library.share.check()) === 'online';
    if (isOnline && !isOfflineErrorCode(error)) {
      catalog.write({
        files: [{ id: photo.id, modifiedMs: photo.modifiedMs, size: photo.size }],
        kind: 'markUnreadable',
      });
      this.#options.onDetailsWritten?.();
    } else {
      await catalog.call('skip', [photo.entry]).catch(() => null);
    }
  }
}
