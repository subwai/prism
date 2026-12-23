import { entryThumbnailKey } from '#library/thumbnails/entry-thumbnail-key';
import type { ThumbnailMaker } from '#library/thumbnails/thumbnail-maker';
import type { HostCatalogEntryRecord } from '#repositories/catalog-entries';
import { LIMITS, NoLongerWantedError, type Priority } from '@prism/library';
import type { PackedThumbnailStore } from '@prism/media';
import { debug, errorMessage, OneAfterAnother, runAFewAtATime } from '@prism/shared';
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
  /** Client's ordered list of thumbnail requests (visible first, then folder-cover / nearby). */
  items: readonly ThumbnailStreamItem[];
  /** Makes the thumbnails that aren't stored yet. */
  maker: ThumbnailMaker;
  /** Soft byte budget for thumbnails kept in flight on this stream. */
  maxInFlightBytes?: number;
  packedStore: PackedThumbnailStore;
  /** Aborts as the client scrolls on, or the library closes. */
  signal: AbortSignal;
}

/** A requested thumbnail of a photo or video the catalog has. */
interface FoundItem {
  entry: HostCatalogEntryRecord;
  /** The key the host stores the thumbnail under. */
  key: string;
  priority: ThumbnailStreamPriority;
}

function mapStreamPriority(priority: ThumbnailStreamPriority): Priority {
  return priority === 'visible' ? 'visible' : 'ahead';
}

function clampInFlightBytes(requested: number | undefined): number {
  const value = requested ?? DEFAULT_MAX_IN_FLIGHT_BYTES;
  return Math.min(MAX_IN_FLIGHT_BYTES, Math.max(MIN_IN_FLIGHT_BYTES, value));
}

/** Writes one frame to `output`, and waits until it has room for more or `signal` aborts. */
async function writeBinaryFrame(
  output: PassThrough,
  header: ThumbnailFrameHeader,
  payload: Uint8Array,
  signal: AbortSignal,
): Promise<void> {
  if (signal.aborted || output.destroyed) {
    return;
  }
  const frame = encodeBinaryFrame(header, payload);
  if (output.write(frame)) {
    return;
  }
  await new Promise<void>((resolve) => {
    function finish(): void {
      output.off('drain', finish);
      output.off('close', finish);
      output.off('error', finish);
      signal.removeEventListener('abort', finish);
      resolve();
    }
    output.once('drain', finish);
    output.once('close', finish);
    output.once('error', finish);
    signal.addEventListener('abort', finish, { once: true });
  });
}

/**
 * Streams the thumbnails a client asked for. Those already stored go out first, in the order
 * asked for. The rest are made a few at a time and go out as each is ready, so a slow video
 * doesn't hold up the photos after it. `missing` is sent only for a thumbnail that can't be made:
 * the client doesn't ask for that one again. While the library's disk is offline, the stream
 * stays open and the thumbnails follow once the disk is back.
 */
export function createThumbnailStream(options: StreamThumbnailsOptions): PassThrough {
  const { signal } = options;
  const output = new PassThrough({
    highWaterMark: Math.min(clampInFlightBytes(options.maxInFlightBytes), 512 * 1024),
  });
  const onAbort = (): void => {
    output.destroy();
  };
  signal.addEventListener('abort', onAbort, { once: true });

  sendThumbnails(options, output)
    .then(() => {
      if (!output.destroyed) {
        output.end();
      }
    })
    .catch((error: unknown) => {
      if (!signal.aborted && !output.destroyed) {
        output.destroy(error instanceof Error ? error : new Error(errorMessage(error)));
      }
    })
    .finally(() => signal.removeEventListener('abort', onAbort));

  return output;
}

async function sendThumbnails(
  options: StreamThumbnailsOptions,
  output: PassThrough,
): Promise<void> {
  const { entriesByNumber, items, maker, packedStore, signal } = options;
  const writes = new OneAfterAnother();
  const sendThumbnail = (entry: number, thumbnailKey: string, bytes: Uint8Array) =>
    writes.run(() =>
      writeBinaryFrame(
        output,
        {
          byteLength: bytes.byteLength,
          contentType: 'image/webp',
          entry,
          kind: 'thumbnail',
          thumbnailKey,
        },
        bytes,
        signal,
      ),
    );
  const sendMissing = (entry: number, thumbnailKey: string) =>
    writes.run(() =>
      writeBinaryFrame(output, { entry, kind: 'missing', thumbnailKey }, EMPTY_PAYLOAD, signal),
    );

  const toMake: FoundItem[] = [];
  for (const item of items) {
    if (signal.aborted) {
      return;
    }
    const entry = entriesByNumber.get(item.entry);
    const key = entry && entryThumbnailKey(entry);
    if (!entry || !key) {
      await sendMissing(item.entry, item.thumbnailKey);
      continue;
    }
    const stored = await packedStore.get(key).catch(() => null);
    if (stored) {
      await sendThumbnail(entry.entry, key, stored);
    } else {
      toMake.push({ entry, key, priority: item.priority });
    }
  }

  await runAFewAtATime({
    limit: LIMITS.thumbnail.visible,
    run: async ({ entry, key, priority }) => {
      try {
        const thumbnail = await maker.make({
          entryId: entry.id,
          key,
          priority: () => (signal.aborted ? null : mapStreamPriority(priority)),
        });
        await sendThumbnail(entry.entry, key, thumbnail);
      } catch (error) {
        if (!signal.aborted && !(error instanceof NoLongerWantedError)) {
          log('thumbnail failed for entry %d (%s): %s', entry.entry, entry.id, errorMessage(error));
          await sendMissing(entry.entry, key);
        }
      }
    },
    takeNext: () => (signal.aborted ? null : (toMake.shift() ?? null)),
  });
}
