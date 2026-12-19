import { setTimeout as delay } from 'node:timers/promises';

/** Mirror read cap while another client or share reader used the disks recently: ~20 MB/s. */
const THROTTLED_MIRROR_BYTES_PER_SECOND = 20 * 1024 * 1024;

/** How long recent disk activity keeps mirror reads throttled after the last read finishes. */
const ACTIVITY_WINDOW_MS = 5000;

/** Options for creating a `ByteRateLimiter`. */
export interface ByteRateLimiterOptions {
  /** Window during which recent disk activity throttles background reads. */
  activityWindowMs?: number;
  /** Maximum bytes per second while disk activity is recent. */
  bytesPerSecond?: number;
  nowMs?: () => number;
  sleep?: (ms: number, signal: AbortSignal) => Promise<void>;
}

/**
 * Paces background byte reads when live clients recently read the library's disks, and stays
 * out of the way (zero wait) when the disks are otherwise idle.
 */
export class ByteRateLimiter {
  readonly #activityWindowMs: number;
  readonly #bytesPerSecond: number;
  readonly #nowMs: () => number;
  readonly #sleep: (ms: number, signal: AbortSignal) => Promise<void>;
  #lastActivityMs = Number.NEGATIVE_INFINITY;
  #nextAvailableMs = 0;

  constructor(options: ByteRateLimiterOptions = {}) {
    this.#activityWindowMs = options.activityWindowMs ?? ACTIVITY_WINDOW_MS;
    this.#bytesPerSecond = options.bytesPerSecond ?? THROTTLED_MIRROR_BYTES_PER_SECOND;
    this.#nowMs = options.nowMs ?? (() => Date.now());
    this.#sleep = options.sleep ?? ((ms, signal) => delay(ms, undefined, { signal }));
  }

  /** Marks that a live client or share reader just touched the library's disks. */
  noteDiskActivity(): void {
    this.#lastActivityMs = this.#nowMs();
  }

  /** Whether recent disk activity is currently throttling background mirror reads. */
  isThrottled(): boolean {
    return this.#nowMs() - this.#lastActivityMs < this.#activityWindowMs;
  }

  /** Waits if needed before reading `bytes`, respecting `signal`. */
  async waitForBytes(bytes: number, signal: AbortSignal): Promise<void> {
    if (bytes <= 0 || !this.isThrottled()) {
      return;
    }
    const now = this.#nowMs();
    const start = Math.max(now, this.#nextAvailableMs);
    const waitMs = start - now;
    const durationMs = (bytes / this.#bytesPerSecond) * 1000;
    this.#nextAvailableMs = start + durationMs;
    if (waitMs > 0) {
      await this.#sleep(waitMs, signal);
    }
  }
}
