import { startHeartbeats } from '#start-heartbeats';
import { SpacedCall } from '@prism/shared';
import type { HostActivity, HostEvent, SyncEventSink } from '@prism/sync';

/** Default throttle window for `catalog-changed` pushes (at most once per second per batch). */
const DEFAULT_CATALOG_CHANGE_THROTTLE_MS = 1000;
/** Default throttle window for `activity` pushes. */
const DEFAULT_ACTIVITY_THROTTLE_MS = 250;

/** Pending `catalog-changed` payload coalesced during the 1-second throttle window. */
export interface CatalogChangedNotice {
  catalogEpoch: string;
  detailsOnly: boolean;
  latestChangeNumber: number;
  libraryId: string;
}

/** Options for creating a `HostEventBroadcaster`. */
export interface HostEventBroadcasterOptions {
  /** Minimum delay between `activity` events (default 250 ms). */
  activityThrottleMs?: number;
  /** Minimum delay between `catalog-changed` events (default 1000 ms). */
  catalogChangeThrottleMs?: number;
  /** Periodic heartbeat interval in ms (`0` disables heartbeats; default 30 s). */
  heartbeatIntervalMs?: number;
  /** Clock function (injectable for tests). */
  nowMs?: () => number;
  /** Called with throttled activity snapshots even when no remote sync clients are connected. */
  onActivity?: (activity: HostActivity) => void;
  /** Called whenever a subscriber connects or disconnects so `connectedClients` updates. */
  onClientCountChanged?: (count: number) => void;
  /** Called whenever the configured library transitions online or offline. */
  onLibraryStatus?: (status: { libraryId: string; online: boolean }) => void;
}

/**
 * Manages live `/api/v1/events` NDJSON subscribers: broadcasts throttled `catalog-changed` (at
 * most once per second), throttled `activity`, immediate `library-status`, and periodic
 * `heartbeat` events, removing disconnected subscribers immediately.
 */
export class HostEventBroadcaster {
  readonly #sinks = new Set<SyncEventSink>();
  readonly #nowMs: () => number;
  readonly #sendCatalogChange: SpacedCall;
  readonly #sendActivity: SpacedCall;
  readonly #stopHeartbeats: () => void;
  readonly #onActivity?: (activity: HostActivity) => void;
  readonly #onClientCountChanged?: (count: number) => void;
  readonly #onLibraryStatus?: (status: { libraryId: string; online: boolean }) => void;

  #lastCatalogKey: string | null = null;
  #pendingCatalog: CatalogChangedNotice | null = null;
  #pendingActivity: HostActivity | null = null;
  #closed = false;

  constructor(options: HostEventBroadcasterOptions = {}) {
    this.#nowMs = options.nowMs ?? Date.now;
    this.#sendCatalogChange = new SpacedCall(
      () => this.#flushCatalogChanged(),
      options.catalogChangeThrottleMs ?? DEFAULT_CATALOG_CHANGE_THROTTLE_MS,
    );
    this.#sendActivity = new SpacedCall(
      () => this.#flushActivity(),
      options.activityThrottleMs ?? DEFAULT_ACTIVITY_THROTTLE_MS,
    );
    this.#stopHeartbeats = startHeartbeats(
      () => this.#broadcast({ kind: 'heartbeat', timestampMs: this.#nowMs() }),
      options.heartbeatIntervalMs,
    );
    this.#onActivity = options.onActivity;
    this.#onClientCountChanged = options.onClientCountChanged;
    this.#onLibraryStatus = options.onLibraryStatus;
  }

  /** Number of currently connected live-event subscribers. */
  get connectedClients(): number {
    return this.#sinks.size;
  }

  /**
   * Registers an open `/api/v1/events` stream, sends any initial snapshot events, and waits until
   * the client disconnects or the host closes.
   */
  async subscribe(sink: SyncEventSink, initialEvents: readonly HostEvent[] = []): Promise<void> {
    if (this.#closed) {
      sink.close();
      return;
    }

    this.#sinks.add(sink);
    this.#onClientCountChanged?.(this.#sinks.size);

    try {
      for (const event of initialEvents) {
        await sink.send(event);
      }
      await sink.closed;
    } catch {
      // Client disconnected or stream closed while writing an initial event.
    } finally {
      this.#removeSink(sink);
    }
  }

  /**
   * Queues a `catalog-changed` event, emitting at most once per second while coalescing
   * `detailsOnly` (`false` wins if any structural change occurred during the throttle window).
   */
  notifyCatalogChanged(notice: CatalogChangedNotice): void {
    if (this.#closed) {
      return;
    }
    const key = `${notice.libraryId}:${notice.catalogEpoch}:${notice.latestChangeNumber}`;
    if (key === this.#lastCatalogKey && !this.#pendingCatalog) {
      return;
    }

    if (this.#pendingCatalog) {
      const sameEpoch =
        this.#pendingCatalog.catalogEpoch === notice.catalogEpoch &&
        this.#pendingCatalog.libraryId === notice.libraryId;
      this.#pendingCatalog = {
        catalogEpoch: notice.catalogEpoch,
        detailsOnly: sameEpoch && this.#pendingCatalog.detailsOnly && notice.detailsOnly,
        latestChangeNumber: sameEpoch
          ? Math.max(this.#pendingCatalog.latestChangeNumber, notice.latestChangeNumber)
          : notice.latestChangeNumber,
        libraryId: notice.libraryId,
      };
    } else {
      this.#pendingCatalog = notice;
    }

    this.#sendCatalogChange.request();
  }

  /** Queues a throttled `activity` event broadcast to all connected clients. */
  notifyActivity(activity: HostActivity): void {
    if (this.#closed || (this.#sinks.size === 0 && !this.#onActivity)) {
      return;
    }
    this.#pendingActivity = activity;
    this.#sendActivity.request();
  }

  /** Immediately broadcasts a `library-status` transition (`online` / `offline`). */
  notifyLibraryStatus(status: { libraryId: string; online: boolean }): void {
    if (this.#closed) {
      return;
    }
    this.#onLibraryStatus?.(status);
    this.repeatLibraryStatus(status);
  }

  /**
   * Sends connected devices the library's status again though it hasn't changed, which has them ask
   * for their role and the host's.
   */
  repeatLibraryStatus(status: { libraryId: string; online: boolean }): void {
    this.#broadcast({
      kind: 'library-status',
      libraryId: status.libraryId,
      online: status.online,
    });
  }

  /** Stops all timers and closes every connected event stream gracefully. */
  close(): void {
    if (this.#closed) {
      return;
    }
    this.#closed = true;
    this.#stopHeartbeats();
    this.#sendCatalogChange.cancel();
    this.#sendActivity.cancel();
    const sinks = [...this.#sinks];
    this.#sinks.clear();
    for (const sink of sinks) {
      sink.close();
    }
  }

  #flushCatalogChanged(): void {
    const pending = this.#pendingCatalog;
    this.#pendingCatalog = null;
    if (!pending || this.#closed) {
      return;
    }
    const key = `${pending.libraryId}:${pending.catalogEpoch}:${pending.latestChangeNumber}`;
    if (key === this.#lastCatalogKey) {
      return;
    }
    this.#lastCatalogKey = key;
    this.#broadcast({
      catalogEpoch: pending.catalogEpoch,
      detailsOnly: pending.detailsOnly,
      kind: 'catalog-changed',
      latestChangeNumber: pending.latestChangeNumber,
      libraryId: pending.libraryId,
      timestampMs: this.#nowMs(),
    });
  }

  #flushActivity(): void {
    const pending = this.#pendingActivity;
    this.#pendingActivity = null;
    if (!pending || this.#closed) {
      return;
    }
    this.#onActivity?.(pending);
    this.#broadcast({
      activity: pending,
      kind: 'activity',
    });
  }

  #broadcast(event: HostEvent): void {
    for (const sink of this.#sinks) {
      sink.send(event).catch(() => {
        this.#removeSink(sink);
      });
    }
  }

  #removeSink(sink: SyncEventSink): void {
    if (!this.#sinks.delete(sink)) {
      return;
    }
    this.#onClientCountChanged?.(this.#sinks.size);
  }
}
