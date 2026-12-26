import { CONNECT_TIMEOUT_MS } from '#hosts/connection/connect-to-host';
import type { HostWorkerConfig } from '#photos/host-config';
import {
  type ClientTlsIdentity,
  connectToHostOrigins,
  hasSameEndpoint,
  type HostClientConnector,
  waitWithBackoff,
} from '#photos/host-worker/sync-connection';
import type { HostAddresses } from '@prism/shared';
import type { SyncTransportClient } from '@prism/sync';

const DEFAULT_INITIAL_BACKOFF_MS = 1000;
const DEFAULT_MAX_BACKOFF_MS = 30_000;

/** Options for `HostReconnect`. */
export interface HostReconnectOptions {
  config: Pick<HostWorkerConfig, 'addresses' | 'displayName' | 'fingerprint' | 'port'>;
  connect: HostClientConnector;
  connectTimeoutMs?: number;
  initialBackoffMs?: number;
  maxBackoffMs?: number;
  signal: AbortSignal;
}

/**
 * Manages the mutable host addresses, per-attempt abort signal, and exponential backoff for
 * `HostSyncClient`. When fresh addresses arrive (for example via mDNS rediscovery), it cancels any
 * in-flight stale-address attempt and wakes backoff immediately so the worker reconnects at once.
 */
export class HostReconnect {
  readonly #options: HostReconnectOptions;
  readonly #connectTimeoutMs: number;
  readonly #initialBackoffMs: number;
  readonly #maxBackoffMs: number;
  #addresses: HostAddresses;
  #port: number;
  #backoffMs: number;
  #attemptController: AbortController | null = null;
  #wakeResolve: (() => void) | null = null;
  #retryImmediately = false;

  constructor(options: HostReconnectOptions) {
    this.#options = options;
    this.#connectTimeoutMs = options.connectTimeoutMs ?? CONNECT_TIMEOUT_MS;
    this.#initialBackoffMs = options.initialBackoffMs ?? DEFAULT_INITIAL_BACKOFF_MS;
    this.#maxBackoffMs = options.maxBackoffMs ?? DEFAULT_MAX_BACKOFF_MS;
    this.#addresses = { ...options.config.addresses };
    this.#port = options.config.port;
    this.#backoffMs = this.#initialBackoffMs;
  }

  /** Delay in milliseconds that the next offline backoff sleep will use. */
  get nextBackoffMs(): number {
    return this.#backoffMs;
  }

  /** Whether newer host addresses arrived since the current attempt began. */
  get shouldRetryImmediately(): boolean {
    return this.#retryImmediately;
  }

  /** Resets backoff to the initial delay after a successful connection or fresh address. */
  resetBackoff(): void {
    this.#backoffMs = this.#initialBackoffMs;
  }

  /** Wakes any sleeping backoff timer immediately (for example on manual refresh or close). */
  wake(): void {
    this.#wakeResolve?.();
  }

  /**
   * Stores updated host addresses. When `canInterrupt` is true (not yet connected), cancels any
   * in-flight connect attempt against the old addresses and wakes backoff immediately.
   */
  updateAddresses(next: { addresses: HostAddresses; port: number }, canInterrupt: boolean): void {
    if (hasSameEndpoint({ addresses: this.#addresses, port: this.#port }, next)) {
      return;
    }
    this.#addresses = { ...next.addresses };
    this.#port = next.port;
    if (!canInterrupt || this.#options.signal.aborted) {
      return;
    }
    this.#retryImmediately = true;
    this.#attemptController?.abort();
    this.#wakeResolve?.();
  }

  /** Connects to the current host addresses, cancellable by `updateAddresses` or worker close. */
  async connect(clientIdentity: ClientTlsIdentity): Promise<SyncTransportClient> {
    this.#retryImmediately = false;
    const attemptController = new AbortController();
    this.#attemptController = attemptController;
    try {
      return await connectToHostOrigins({
        clientIdentity,
        config: {
          addresses: this.#addresses,
          displayName: this.#options.config.displayName,
          fingerprint: this.#options.config.fingerprint,
          port: this.#port,
        },
        connect: this.#options.connect,
        connectTimeoutMs: this.#connectTimeoutMs,
        signal: AbortSignal.any([this.#options.signal, attemptController.signal]),
      });
    } finally {
      if (this.#attemptController === attemptController) {
        this.#attemptController = null;
      }
    }
  }

  /** Waits for the current backoff delay unless woken early by `wake()`, `updateAddresses()`, or close. */
  async waitBeforeRetry(): Promise<void> {
    if (this.#retryImmediately) {
      this.#backoffMs = this.#initialBackoffMs;
      return;
    }
    await waitWithBackoff({
      delayMs: this.#backoffMs,
      registerWake: (wake) => {
        this.#wakeResolve = wake;
      },
      signal: this.#options.signal,
    });
    this.#backoffMs = this.#retryImmediately
      ? this.#initialBackoffMs
      : Math.min(this.#maxBackoffMs, this.#backoffMs * 2);
  }
}
