import type { HostCatalogStore } from '#photos/host-worker/catalog-store';
import type { ReadableHost } from '#photos/host-worker/library-hosts';
import {
  collectScreenThumbnailCandidates,
  type PrioritizedThumbnailCandidate,
} from '#photos/host-worker/screen-candidates';
import { readyThumbnail } from '#photos/worker/on-screen/cached-thumbnails';
import { LatestScreenContents } from '#photos/worker/on-screen/screen-contents';
import type { NumberedCatalogEntry } from '@prism/catalog';
import {
  entryThumbnailKey,
  hasThumbnail,
  mediaKind,
  storeThumbnailBytes,
  type ThumbnailCache,
} from '@prism/media';
import { debug, type ScreenContents, type ThumbnailUpdate } from '@prism/shared';
import {
  API_VERSION_HEADERS,
  HOST_API_PATHS,
  readBinaryFrames,
  ThumbnailFrameHeaderSchema,
  type ThumbnailStreamItem,
  type ThumbnailStreamRequest,
} from '@prism/sync';
import { LRUCache } from 'lru-cache';

const log = debug('host-worker:thumbnails');

// About two screens of ~150 thumbnails at ~14 KB each, keeping fast scrolls responsive.
const DEFAULT_MAX_IN_FLIGHT_BYTES = 4 * 1024 * 1024;
// Remembers thumbnails the host recently reported missing so repeated screen updates skip them.
const MAX_MISSING_KEYS = 2048;

/** Options for creating a `HostThumbnailStreamer`. */
export interface HostThumbnailStreamerOptions {
  /** Shared local 5 GB thumbnail cache on disk; checked before every network request. */
  cache: ThumbnailCache;
  catalogStore: HostCatalogStore;
  /** The host to ask for thumbnails now, or `null` while none can be reached. */
  getHost: () => ReadableHost | null;
  /** Soft byte budget of thumbnails kept in flight on one stream (~2 screens). */
  maxInFlightBytes?: number;
  /** Broadcasts each arrived or failed thumbnail to connected windows. */
  sendThumbnail: (update: ThumbnailUpdate) => void;
}

/** A thumbnail asked of the host. */
interface ExpectedThumbnail {
  /** The photo or video it is of, with the edits it shows. */
  entry: NumberedCatalogEntry;
  thumbnailKey: string;
}

/**
 * Streams uncached thumbnails in screen order from Prism Host into the local 5 GB `ThumbnailCache`,
 * cancelling stale streams immediately whenever the user scrolls so the visible screen never waits
 * behind off-screen tiles.
 */
export class HostThumbnailStreamer {
  readonly #options: HostThumbnailStreamerOptions;
  readonly #screen = new LatestScreenContents();
  readonly #missing = new LRUCache<string, true>({ max: MAX_MISSING_KEYS });
  readonly #maxInFlightBytes: number;
  #generation = 0;
  #activeController: AbortController | null = null;
  #activeRun: Promise<void> | null = null;

  constructor(options: HostThumbnailStreamerOptions) {
    this.#options = options;
    this.#maxInFlightBytes = options.maxInFlightBytes ?? DEFAULT_MAX_IN_FLIGHT_BYTES;
  }

  /**
   * Returns the local cache key for `entryId` if its thumbnail is already in the local 5 GB cache,
   * or `null` on a miss. Never touches the network.
   */
  async findCachedThumbnail(entryId: string): Promise<string | null> {
    if (!mediaKind(entryId)) {
      return null;
    }
    const entry = await this.#options.catalogStore.findEntry(entryId);
    const key = entry ? entryThumbnailKey(entry) : null;
    if (!key) {
      return null;
    }
    return (await hasThumbnail(this.#options.cache, key)) ? key : null;
  }

  /**
   * Replaces what the window currently shows, cancels any stale in-flight thumbnail stream, and
   * opens a fresh screen-order stream for uncached thumbnails when the host is online.
   */
  updateScreen(contents: ScreenContents): void {
    this.#screen.update(contents);
    this.#restartStream();
  }

  /**
   * Asks again for what is on screen, once the host comes back online or another stands in for it.
   * What a host couldn't make before is asked for too: it may have restarted, or its photos may be
   * reachable again.
   */
  onHostOnline(): void {
    this.#missing.clear();
    if (this.#hasScreen()) {
      this.#restartStream();
    }
  }

  /**
   * Asks for the thumbnails the screen shows since the catalog changed. The window reports its
   * screen again only when it shows other entries, but a folder already on screen can get covers
   * as the host lists its photos.
   */
  onCatalogUpdated(): void {
    if (this.#hasScreen()) {
      this.#restartStream();
    }
  }

  /** Forgets previously missing thumbnail keys and re-requests the current screen. */
  reset(): void {
    this.#missing.clear();
    this.#restartStream();
  }

  /** Waits for the currently active screen stream (if any) to settle; useful for tests. */
  whenIdle(): Promise<void> {
    return this.#activeRun ?? Promise.resolve();
  }

  /** Cancels any active thumbnail stream before shutting down. */
  close(): void {
    this.#generation += 1;
    this.#activeController?.abort();
    this.#activeController = null;
  }

  #hasScreen(): boolean {
    return this.#screen.shown.size > 0 || this.#screen.views.length > 0;
  }

  #restartStream(): void {
    this.#generation += 1;
    const generation = this.#generation;
    this.#activeController?.abort();
    this.#activeController = null;
    this.#activeRun = this.#streamCurrentScreen(generation).catch((error: unknown) => {
      if (generation === this.#generation) {
        log('thumbnail stream ended: %s', String(error));
      }
    });
  }

  /** What to ask `host` for: those of `candidates` this Mac has no thumbnail of, that `host` has. */
  async #findWanted(
    host: ReadableHost,
    candidates: readonly PrioritizedThumbnailCandidate[],
    generation: number,
  ): Promise<{
    expectedByNumber: Map<number, ExpectedThumbnail>;
    items: ThumbnailStreamItem[];
  }> {
    const numbered = await this.#options.catalogStore.withCatalog((catalog) =>
      catalog.call(
        'numberedEntriesAt',
        candidates.map((candidate) => candidate.entryId),
      ),
    );
    const byId = new Map(numbered.map((entry) => [entry.id, entry]));
    const uncached: (ExpectedThumbnail & Pick<ThumbnailStreamItem, 'priority'>)[] = [];
    for (const candidate of candidates) {
      if (generation !== this.#generation) {
        break;
      }
      const entry = byId.get(candidate.entryId);
      const key = entry ? entryThumbnailKey(entry) : null;
      if (!entry || !key || this.#missing.has(key)) {
        continue;
      }
      if (await hasThumbnail(this.#options.cache, key).catch(() => false)) {
        continue;
      }
      uncached.push({ entry, priority: candidate.priority, thumbnailKey: key });
    }

    const items: ThumbnailStreamItem[] = [];
    const expectedByNumber = new Map<number, ExpectedThumbnail>();
    const numbers =
      uncached.length > 0 ? await host.numbersOf(uncached.map(({ entry }) => entry)) : null;
    for (const { entry, priority, thumbnailKey } of uncached) {
      const number = numbers?.get(entry.id);
      if (number !== undefined) {
        items.push({ entry: number, priority, thumbnailKey });
        expectedByNumber.set(number, { entry, thumbnailKey });
      }
    }
    return { expectedByNumber, items };
  }

  async #streamCurrentScreen(generation: number): Promise<void> {
    const host = this.#options.getHost();
    if (!host) {
      return;
    }
    const candidates = await collectScreenThumbnailCandidates({
      catalogStore: this.#options.catalogStore,
      isCurrent: () => generation === this.#generation,
      screen: this.#screen,
    });
    if (candidates.length === 0 || generation !== this.#generation) {
      return;
    }

    const { expectedByNumber, items } = await this.#findWanted(host, candidates, generation);
    if (items.length === 0 || generation !== this.#generation) {
      return;
    }

    const controller = new AbortController();
    this.#activeController = controller;
    const payload: ThumbnailStreamRequest = { items, maxInFlightBytes: this.#maxInFlightBytes };
    const body = Buffer.from(JSON.stringify(payload), 'utf8');
    const response = await host.client.openStream({
      body,
      headers: {
        ...API_VERSION_HEADERS,
        'content-length': String(body.byteLength),
        'content-type': 'application/json; charset=utf-8',
      },
      method: 'POST',
      path: HOST_API_PATHS.thumbnailsStream,
      signal: controller.signal,
    });

    try {
      if (response.status !== 200) {
        log('host rejected thumbnail stream with HTTP %d', response.status);
        return;
      }
      await this.#consumeFrames({
        body: response.body,
        expectedByNumber,
        generation,
        signal: controller.signal,
      });
    } finally {
      response.close();
      if (this.#activeController === controller) {
        this.#activeController = null;
      }
    }
  }

  async #consumeFrames(params: {
    body: Parameters<typeof readBinaryFrames>[0];
    expectedByNumber: ReadonlyMap<number, ExpectedThumbnail>;
    generation: number;
    signal: AbortSignal;
  }): Promise<void> {
    const { body, expectedByNumber, generation, signal } = params;
    for await (const frame of readBinaryFrames(body, {
      schema: ThumbnailFrameHeaderSchema,
      signal,
    })) {
      if (generation !== this.#generation) {
        break;
      }
      const expected = expectedByNumber.get(frame.header.entry);
      if (!expected) {
        continue;
      }
      // Always store and mark missing under our own computed hex key so cache lookups stay
      // consistent and an untrusted wire key can never influence local cache file paths.
      switch (frame.header.kind) {
        case 'thumbnail': {
          await storeThumbnailBytes(this.#options.cache, expected.thumbnailKey, frame.payload);
          this.#options.sendThumbnail({
            entryId: expected.entry.id,
            ...readyThumbnail(expected.thumbnailKey, expected.entry.adjustmentsHash),
          });
          break;
        }
        case 'missing': {
          this.#missing.set(expected.thumbnailKey, true);
          this.#options.sendThumbnail({
            entryId: expected.entry.id,
            message: 'Thumbnail is not available on the host.',
            status: 'failed',
          });
          break;
        }
        default: {
          frame.header satisfies never;
        }
      }
    }
  }
}
