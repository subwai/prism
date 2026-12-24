import type { HostCatalogStore } from '#photos/host-worker/catalog-store';
import { type CatalogSyncUpdate, runCatalogSyncPass } from '#photos/host-worker/catalog-sync';
import { debug, errorMessage, JoinableRun } from '@prism/shared';
import type { SyncTransportClient } from '@prism/sync';

const log = debug('host-worker:sync');

/** What `CatalogSyncRunner` works with. */
export interface CatalogSyncRunnerOptions {
  catalogStore: HostCatalogStore;
  /** The worker's connection to the host, or `null` while it is offline. */
  getClient: () => SyncTransportClient | null;
  /** Called after each pass that updated the local catalog. */
  onCatalogUpdated: (update: CatalogSyncUpdate) => Promise<void> | void;
  /** Called if an older snapshot has to be migrated first. */
  onUpgrading?: () => void;
  requestTimeoutMs: number;
  signal: AbortSignal;
}

/**
 * Brings the local catalog up to date with the host's, one pass at a time. However often a sync is
 * asked for during a pass, one more runs after it.
 */
export class CatalogSyncRunner {
  readonly #options: CatalogSyncRunnerOptions;
  readonly #run = new JoinableRun(() => this.#syncWhileAsked());
  #isAsked = false;
  /** The catalog epoch the host last named, which says at once whether a snapshot is needed. */
  #hostEpoch: string | null = null;

  constructor(options: CatalogSyncRunnerOptions) {
    this.#options = options;
  }

  /** Syncs soon, if the host can be reached and this Prism can write the catalog. */
  request(hostEpoch?: string | null): void {
    const { catalogStore, getClient, signal } = this.#options;
    if (!getClient() || catalogStore.isReadOnlyNewer) {
      return;
    }
    this.#isAsked = true;
    this.#hostEpoch = hostEpoch ?? this.#hostEpoch;
    this.#run.run().catch((error: unknown) => {
      if (!signal.aborted) {
        log('background sync failed: %s', errorMessage(error));
      }
    });
  }

  /** Waits for the passes under way, if any; for tests. */
  async whenIdle(): Promise<void> {
    await this.#run.underWay;
  }

  async #syncWhileAsked(): Promise<void> {
    const { getClient, signal } = this.#options;
    let client = getClient();
    while (this.#isAsked && !signal.aborted && client) {
      this.#isAsked = false;
      const hostEpoch = this.#hostEpoch;
      this.#hostEpoch = null;
      await this.#syncOnce(client, hostEpoch);
      client = getClient();
    }
  }

  async #syncOnce(client: SyncTransportClient, hostEpoch: string | null): Promise<void> {
    const { catalogStore, onCatalogUpdated, onUpgrading, requestTimeoutMs, signal } = this.#options;
    const result = await runCatalogSyncPass({
      catalogStore,
      client,
      hostEpoch,
      onUpgrading,
      requestTimeoutMs,
      signal,
    });
    if (result.kind === 'updated') {
      // The host may have listed much more since it made its snapshot, so those changes are next.
      this.#isAsked ||= result.update.kind === 'snapshot';
      await onCatalogUpdated(result.update);
    }
  }
}
