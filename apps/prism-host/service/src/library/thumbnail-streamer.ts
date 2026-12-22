import { entryThumbnailKey, renderVideoThumbnailBytes } from '#library/entry-thumbnail-key';
import type { HostCatalogEntryRecord } from '#repositories/catalog-entries';
import type { PhotoLibrary, Priority } from '@prism/library';
import {
  mediaKind,
  type PackedThumbnailStore,
  readPhotoOnce,
  type VideoStillOptions,
} from '@prism/media';
import { debug, errorMessage } from '@prism/shared';
import {
  encodeBinaryFrame,
  type ThumbnailFrameHeader,
  type ThumbnailStreamItem,
  type ThumbnailStreamPriority,
} from '@prism/sync';
import { PassThrough } from 'node:stream';

const log = debug('host:thumbnails');

/** Default soft in-flight byte budget (~2 screens of ~150 WebP thumbnails). */
const DEFAULT_MAX_IN_FLIGHT_BYTES = 4 * 1024 * 1024;
const MIN_IN_FLIGHT_BYTES = 64 * 1024;
const MAX_IN_FLIGHT_BYTES = 8 * 1024 * 1024;
const EMPTY_PAYLOAD = new Uint8Array(0);

/** Options for streaming screen-order thumbnail binary frames to a client. */
export interface StreamThumbnailsOptions {
  /** Lookup map from numeric `entry` ID to catalog entry metadata. */
  entriesByNumber: ReadonlyMap<number, HostCatalogEntryRecord>;
  /** Optional ffmpeg binary configuration for on-demand video thumbnails. */
  ffmpeg?: VideoStillOptions;
  /** Client's ordered list of thumbnail requests (visible first, then folder-cover / nearby). */
  items: readonly ThumbnailStreamItem[];
  library: PhotoLibrary;
  /** Soft byte budget for thumbnails kept in flight on this stream. */
  maxInFlightBytes?: number;
  /** Called whenever an on-demand thumbnail is generated and packed into the store. */
  onThumbnailPacked?: () => void;
  packedStore: PackedThumbnailStore;
  /** Aborts immediately when the scrolling client cancels the HTTP/2 stream. */
  signal: AbortSignal;
}

function mapStreamPriority(priority: ThumbnailStreamPriority): Priority {
  return priority === 'visible' ? 'visible' : 'ahead';
}

function clampInFlightBytes(requested: number | undefined): number {
  const value = requested ?? DEFAULT_MAX_IN_FLIGHT_BYTES;
  return Math.min(MAX_IN_FLIGHT_BYTES, Math.max(MIN_IN_FLIGHT_BYTES, value));
}

/** Writes one encoded binary frame to `output`, respecting stream backpressure and cancellation. */
async function writeBinaryFrame(
  output: PassThrough,
  header: ThumbnailFrameHeader,
  payload: Uint8Array,
  signal: AbortSignal,
): Promise<boolean> {
  if (signal.aborted || output.destroyed) {
    return false;
  }
  const frame = encodeBinaryFrame(header, payload);
  if (output.write(frame)) {
    return true;
  }
  return await new Promise<boolean>((resolve) => {
    let settled = false;
    function finish(ok: boolean): void {
      if (settled) {
        return;
      }
      settled = true;
      output.off('drain', onDrain);
      output.off('close', onStop);
      output.off('error', onStop);
      signal.removeEventListener('abort', onStop);
      resolve(ok);
    }
    function onDrain(): void {
      finish(true);
    }
    function onStop(): void {
      finish(false);
    }
    output.once('drain', onDrain);
    output.once('close', onStop);
    output.once('error', onStop);
    signal.addEventListener('abort', onStop, { once: true });
  });
}

async function generateAndPackThumbnail(options: {
  entry: HostCatalogEntryRecord;
  ffmpeg?: VideoStillOptions;
  library: PhotoLibrary;
  packedStore: PackedThumbnailStore;
  priority: ThumbnailStreamPriority;
  signal: AbortSignal;
  thumbnailKey: string;
}): Promise<Uint8Array | null> {
  const { entry, ffmpeg, library, packedStore, priority, signal, thumbnailKey } = options;
  if (signal.aborted || library.share.state !== 'online') {
    return null;
  }
  const kind = mediaKind(entry.id);
  if (!kind) {
    return null;
  }

  const schedulerPriority = mapStreamPriority(priority);
  const onAbort = (): void => {
    library.scheduler.reschedule();
  };
  signal.addEventListener('abort', onAbort, { once: true });

  try {
    const bytes = await library.scheduler.run(
      'thumbnail',
      thumbnailKey,
      () => (signal.aborted ? null : schedulerPriority),
      async (jobSignal) => {
        const combinedSignal = AbortSignal.any([jobSignal, signal]);
        // Re-check packed store in case the background media pass finished while waiting in queue.
        const packed = await packedStore.get(thumbnailKey);
        if (packed) {
          return packed;
        }
        const filePath = await library.resolve(entry.id);
        if (kind === 'image') {
          const result = await readPhotoOnce(filePath, {
            decodeSlot: (decode) =>
              library.scheduler.run(
                'decode',
                `thumb-decode:${thumbnailKey}`,
                () => (combinedSignal.aborted ? null : schedulerPriority),
                decode,
              ),
            signal: combinedSignal,
          });
          await packedStore.put(thumbnailKey, result.thumbnail);
          return result.thumbnail;
        }
        const videoBytes = await library.scheduler.run(
          'decode',
          `thumb-video:${thumbnailKey}`,
          () => (combinedSignal.aborted ? null : schedulerPriority),
          () => renderVideoThumbnailBytes(filePath, combinedSignal, ffmpeg),
        );
        await packedStore.put(thumbnailKey, videoBytes);
        return videoBytes;
      },
    );
    return bytes;
  } catch (error) {
    if (!signal.aborted) {
      log(
        'on-demand thumbnail failed for entry %d (%s): %s',
        entry.entry,
        entry.id,
        errorMessage(error),
      );
    }
    return null;
  } finally {
    signal.removeEventListener('abort', onAbort);
  }
}

/**
 * Creates a backpressure-aware binary-frame stream serving requested thumbnails in screen order:
 * packed store hits go out immediately; misses generate on-demand through `PhotoLibrary.scheduler`
 * while online (never touching disk while offline) and stop at once when `signal` aborts.
 */
export function createThumbnailStream(options: StreamThumbnailsOptions): PassThrough {
  const { entriesByNumber, ffmpeg, items, library, onThumbnailPacked, packedStore, signal } =
    options;
  const maxInFlightBytes = clampInFlightBytes(options.maxInFlightBytes);
  const output = new PassThrough({
    highWaterMark: Math.min(maxInFlightBytes, 512 * 1024),
  });

  const onAbort = (): void => {
    output.destroy();
  };
  signal.addEventListener('abort', onAbort, { once: true });

  const produce = async (): Promise<void> => {
    try {
      for (const item of items) {
        if (signal.aborted || output.destroyed) {
          return;
        }
        const entry = entriesByNumber.get(item.entry);
        const computedKey = entry ? entryThumbnailKey(entry) : null;
        if (!entry || !computedKey) {
          const ok = await writeBinaryFrame(
            output,
            { entry: item.entry, kind: 'missing', thumbnailKey: item.thumbnailKey },
            EMPTY_PAYLOAD,
            signal,
          );
          if (!ok) {
            return;
          }
          continue;
        }

        let bytes = await packedStore.get(computedKey).catch(() => null);
        if (!bytes && !signal.aborted && library.share.state === 'online') {
          const generated = await generateAndPackThumbnail({
            entry,
            ffmpeg,
            library,
            packedStore,
            priority: item.priority,
            signal,
            thumbnailKey: computedKey,
          });
          if (generated) {
            bytes = generated;
            onThumbnailPacked?.();
          }
        }

        if (signal.aborted || output.destroyed) {
          return;
        }

        const header: ThumbnailFrameHeader = bytes
          ? {
              byteLength: bytes.byteLength,
              contentType: 'image/webp',
              entry: item.entry,
              kind: 'thumbnail',
              thumbnailKey: computedKey,
            }
          : {
              entry: item.entry,
              kind: 'missing',
              thumbnailKey: computedKey,
            };
        const ok = await writeBinaryFrame(output, header, bytes ?? EMPTY_PAYLOAD, signal);
        if (!ok) {
          return;
        }
      }
    } finally {
      signal.removeEventListener('abort', onAbort);
      if (!output.destroyed && !output.writableEnded) {
        output.end();
      }
    }
  };

  produce().catch((error: unknown) => {
    if (!signal.aborted && !output.destroyed) {
      output.destroy(error instanceof Error ? error : new Error(errorMessage(error)));
    }
  });

  return output;
}
