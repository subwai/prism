import { PHOTOS_READ_TOGETHER } from '#details/details-batch-size';
import { filesOwnFailures, type Share } from '#disk/share/share';
import { readSidecarText } from '#disk/sidecar-file';
import type { Scheduler } from '#scheduler/scheduler';
import type { Catalog, ParsedAdjustmentsWrite, UnreadAdjustments } from '@prism/catalog';
import { debug, errorMessage, runAFewAtATime } from '@prism/shared';
import { parseXmpAdjustments } from '@prism/xmp-adjustments';

const log = debug('library:adjustments');

// How many unread sidecar rows to pull from the catalog per page.
const UNREAD_BATCH_SIZE = 64;

export interface AdjustmentsReaderSources {
  root: string;
  catalog: Catalog;
  signal: AbortSignal;
  /**
   * Orders every read of the disk. Sidecars are read in the background using the `details`
   * concurrency budget, pausing while the share is offline, paused by the user, or during a launch
   * check, and yielding to foreground thumbnails and conversions.
   */
  scheduler: Scheduler;
  /** Whether the library's folder can be reached, deciding whether a read failure is permanent. */
  share: Share;
  /** Optional hook called whenever parsed or unreadable adjustments are written to the catalog. */
  onAdjustmentsWritten?: (() => void) | undefined;
}

/** Parses `.xmp` sidecar text into a `storeAdjustments` payload guarded by its listed stats. */
function buildSidecarAdjustmentsWrite(
  item: UnreadAdjustments,
  xmpText: string,
): ParsedAdjustmentsWrite {
  const { adjustments, adjustmentsHash } = parseXmpAdjustments(xmpText, { source: 'sidecar' });
  const hasUnsupported = (adjustments.unsupported?.length ?? 0) > 0;
  return {
    adjustmentsHash,
    adjustmentsJson:
      adjustmentsHash !== null || hasUnsupported ? JSON.stringify(adjustments) : null,
    hasUnsupported,
    id: item.id,
    readState: 1,
    sidecarModifiedMs: item.sidecarModifiedMs,
    sidecarSize: item.sidecarSize,
    source: 'sidecar',
  };
}

/**
 * Reads unread `.xmp` sidecars in the background, parses Lightroom `crs:*` adjustments via
 * `@prism/xmp-adjustments`, and writes the results into `entry_adjustments` (and
 * `entries.adjustments_hash`).
 */
export class AdjustmentsReader {
  #woken: PromiseWithResolvers<null> | null = null;
  #idle: PromiseWithResolvers<null> | null = null;
  #started = false;
  #isWoken = false;
  #cursor = 0;
  #waiting: UnreadAdjustments[] = [];
  /** Entries currently being read so concurrent batch queries never pick them up twice. */
  readonly #reading = new Set<number>();
  /** Entries skipped after transient/offline failures until the share returns or a restart. */
  readonly #skipped = new Set<number>();

  constructor(private readonly sources: AdjustmentsReaderSources) {}

  /** Starts reading unread sidecars, once. */
  start(): void {
    if (this.#started) {
      return;
    }
    this.#started = true;
    // Closing wakes an idle run and unblocks anyone waiting for idle, so shutdown never hangs.
    this.sources.signal.addEventListener(
      'abort',
      () => {
        this.wake();
        this.#settleIdle();
      },
      { once: true },
    );
    this.#run().catch((error: unknown) => {
      if (!this.sources.signal.aborted) {
        log('adjustments reader stopped unexpectedly: %s', errorMessage(error));
      }
      this.#settleIdle();
    });
  }

  /** Wakes the reader after new or modified `.xmp` sidecars are recorded in the catalog. */
  wake(): void {
    this.#isWoken = true;
    if (this.#woken && !this.sources.signal.aborted) {
      this.#idle ??= Promise.withResolvers();
    }
    this.#woken?.resolve(null);
  }

  /** Clears session-skipped entries (such as after an offline share returns) and wakes. */
  retrySkipped(): void {
    this.#skipped.clear();
    this.wake();
  }

  /** Resolves once the reader has drained every known unread sidecar, or when the library closes. */
  async whenIdle(): Promise<void> {
    await this.#idle?.promise;
  }

  #settleIdle(): void {
    this.#idle?.resolve(null);
    this.#idle = null;
  }

  async #run(): Promise<void> {
    const { signal } = this.sources;
    try {
      while (!signal.aborted) {
        this.#isWoken = false;
        this.#cursor = 0;
        this.#idle ??= Promise.withResolvers();
        await runAFewAtATime({
          limit: PHOTOS_READ_TOGETHER,
          run: (item) => this.#readSidecar(item),
          takeNext: () => this.#takeNext(),
        });
        if (!signal.aborted && this.#isWoken) {
          continue;
        }
        this.#settleIdle();
        if (!signal.aborted) {
          this.#woken = Promise.withResolvers();
          await this.#woken.promise;
          this.#woken = null;
        }
      }
    } finally {
      this.#woken = null;
      this.#settleIdle();
    }
  }

  readonly #priority = () => (this.sources.signal.aborted ? null : ('background' as const));

  async #takeNext(): Promise<UnreadAdjustments | null> {
    if (this.#waiting.length === 0) {
      this.#waiting = await this.#nextBatch();
    }
    const next = this.#waiting.shift();
    if (!next || this.sources.signal.aborted) {
      return null;
    }
    this.#reading.add(next.entry);
    return next;
  }

  async #nextBatch(): Promise<UnreadAdjustments[]> {
    const { catalog, signal } = this.sources;
    while (!signal.aborted) {
      const listed = await catalog
        .call('unreadAdjustments', this.#cursor, UNREAD_BATCH_SIZE)
        .catch((): UnreadAdjustments[] => []);
      const last = listed.at(-1);
      if (!last) {
        return [];
      }
      this.#cursor = last.entry;
      const ready = listed.filter(
        (item) => !this.#reading.has(item.entry) && !this.#skipped.has(item.entry),
      );
      if (ready.length > 0) {
        return ready;
      }
      if (listed.length < UNREAD_BATCH_SIZE) {
        return [];
      }
    }
    return [];
  }

  async #readSidecar(item: UnreadAdjustments): Promise<void> {
    const { catalog, onAdjustmentsWritten, root, scheduler, signal } = this.sources;
    try {
      if (item.source !== 'sidecar' || item.sidecarName === null) {
        this.#markUnreadable(item);
        return;
      }
      const { sidecarName } = item;
      const write = await scheduler.run(
        'details',
        `adjustments:${item.id}`,
        this.#priority,
        async (jobSignal) => {
          const text = await readSidecarText(root, item.id, sidecarName, jobSignal);
          return buildSidecarAdjustmentsWrite(item, text);
        },
      );
      catalog.write({ adjustments: [write], kind: 'storeAdjustments' });
      onAdjustmentsWritten?.();
    } catch (error) {
      if (!signal.aborted) {
        await this.#recordFailure(item, error);
      }
    } finally {
      this.#reading.delete(item.entry);
    }
  }

  #markUnreadable(item: UnreadAdjustments): void {
    const { catalog, onAdjustmentsWritten } = this.sources;
    catalog.write({
      adjustments: [
        {
          adjustmentsHash: null,
          adjustmentsJson: null,
          hasUnsupported: false,
          id: item.id,
          readState: 2,
          sidecarModifiedMs: item.sidecarModifiedMs,
          sidecarSize: item.sidecarSize,
          source: item.source,
        },
      ],
      kind: 'storeAdjustments',
    });
    onAdjustmentsWritten?.();
  }

  async #recordFailure(item: UnreadAdjustments, error: unknown): Promise<void> {
    const [isFilesOwn] = await filesOwnFailures(this.sources.share, [{ error }]);
    if (isFilesOwn) {
      this.#markUnreadable(item);
    } else {
      this.#skipped.add(item.entry);
    }
  }
}
