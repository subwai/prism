import { CONNECT_TIMEOUT_MS } from '#hosts/connection/connect-to-host';
import type {
  HostAddressUpdate,
  HostWorkerConfig,
  OriginalPlace,
  OtherHost,
} from '#photos/host-config';
import { isSameFile } from '#photos/host-worker/same-file';
import type { HostSyncClient } from '#photos/host-worker/sync-client';
import {
  type ClientTlsIdentity,
  connectToHostOrigins,
  defaultHostConnector,
  hasSameEndpoint,
  type HostClientConnector,
  openHostEventStream,
  readClientIdentityFile,
  verifyHostCapabilities,
  waitWithBackoff,
} from '#photos/host-worker/sync-connection';
import type { NumberedCatalogEntry } from '@prism/catalog';
import { debug, errorMessage, Listeners, needsConversion } from '@prism/shared';
import {
  API_VERSION_HEADERS,
  EntryNumbersResponseSchema,
  HOST_API_PATHS,
  type SyncTransportClient,
} from '@prism/sync';

const log = debug('host-worker:other-hosts');

const REQUEST_TIMEOUT_MS = 15_000;
/** How long to wait before trying the other hosts again, once none of them answered. */
const RETRY_MS = 30_000;

/** A host this Mac is connected to, and what it takes to read the library's files from it. */
export interface ReadableHost {
  client: SyncTransportClient;
  displayName: string;
  hostId: string;
  /** The number this host knows each of `entries` by, by entry ID, without those it doesn't have. */
  numbersOf: (entries: readonly NumberedCatalogEntry[]) => Promise<Map<string, number>>;
}

/** The library's own host, whose catalog this Mac has a copy of, so it already has the numbers. */
export function ownHost(
  { displayName, hostId }: Pick<HostWorkerConfig, 'displayName' | 'hostId'>,
  client: SyncTransportClient,
): ReadableHost {
  return {
    client,
    displayName,
    hostId,
    numbersOf: (entries) => Promise.resolve(new Map(entries.map(({ entry, id }) => [id, entry]))),
  };
}

/**
 * Asks another host for the numbers it gave `entries`, as each host numbers its own catalog. A file
 * it has in another version, such as one it hasn't copied the last change or edits of, counts as
 * missing: its thumbnail would be kept as the newer version's.
 */
async function askForNumbers(
  client: SyncTransportClient,
  entries: readonly NumberedCatalogEntry[],
): Promise<Map<string, number>> {
  const { body } = await client.requestJson({
    body: { paths: entries.map(({ id }) => id) },
    headers: API_VERSION_HEADERS,
    method: 'POST',
    path: HOST_API_PATHS.entryNumbers,
    schema: EntryNumbersResponseSchema,
    timeoutMs: REQUEST_TIMEOUT_MS,
  });
  const listed = new Map(entries.map((entry) => [entry.id, entry]));
  const numbers = new Map<string, number>();
  for (const file of body.files) {
    const entry = listed.get(file.path);
    const isSameVersion =
      entry &&
      isSameFile({ mtimeMs: file.modifiedMs, size: file.size }, entry) &&
      (file.adjustmentsHash ?? null) === (entry.adjustmentsHash ?? null);
    if (isSameVersion) {
      numbers.set(file.path, file.entry);
    }
  }
  return numbers;
}

/** Options for `LibraryHosts`. */
export interface LibraryHostsOptions {
  /** This Mac's certificate and key, for tests; otherwise read from `config.identityFile`. */
  clientIdentity?: ClientTlsIdentity;
  config: HostWorkerConfig;
  /** Custom HTTP/2 connector (for unit tests); defaults to `defaultHostConnector`. */
  connect?: HostClientConnector;
  /** Delay between retry cycles when no other host answered (for tests). */
  retryMs?: number;
  syncClient: Pick<HostSyncClient, 'getClient' | 'onStatusChange'>;
}

/**
 * Which host to read the library's thumbnails and originals from: its own or, while that can't be
 * reached, another paired host that has the same library, such as a mirror. The window keeps
 * showing this Mac's copy of the catalog all along, and edits only ever go to the library's own host.
 */
export class LibraryHosts {
  readonly #options: LibraryHostsOptions;
  readonly #connect: HostClientConnector;
  readonly #retryMs: number;
  readonly #stopListening: () => void;
  readonly #otherHostListeners = new Listeners();
  #otherHosts: OtherHost[];
  #otherHost: ReadableHost | null = null;
  /** Ends the connection to another host; `null` while the library's own host doesn't need one. */
  #lookingForOther: AbortController | null = null;
  #wakeRetry: (() => void) | null = null;
  #retryImmediately = false;

  constructor(options: LibraryHostsOptions) {
    this.#options = options;
    this.#connect = options.connect ?? defaultHostConnector;
    this.#retryMs = options.retryMs ?? RETRY_MS;
    this.#otherHosts = options.config.otherHosts.map((host) => ({
      ...host,
      addresses: { ...host.addresses },
    }));
    this.#stopListening = options.syncClient.onStatusChange((status) => {
      if (status.kind === 'offline') {
        this.#lookForOther();
      } else {
        this.#stopUsingOther();
      }
    });
  }

  /** Calls `listener` when another host starts or stops standing in for the library's own. */
  onOtherHostChange = (listener: () => void): (() => void) =>
    this.#otherHostListeners.add(listener);

  /** The host to read files from now, or `null` while none can be reached. */
  current(): ReadableHost | null {
    const { config, syncClient } = this.#options;
    const client = syncClient.getClient();
    return client ? ownHost(config, client) : this.#otherHost;
  }

  /** The name of the host standing in for the library's own, or `null` while none does. */
  otherHostName(): string | null {
    return this.#options.syncClient.getClient() ? null : (this.#otherHost?.displayName ?? null);
  }

  /**
   * Where to read the original of `entry`. That is the library's own host if no other has it too,
   * so opening it fails for the reason the user sees: that host is offline.
   */
  async locate(entry: NumberedCatalogEntry): Promise<OriginalPlace> {
    const host = this.current();
    const numbers = await host?.numbersOf([entry]).catch(() => null);
    const number = numbers?.get(entry.id);
    const place =
      host && number !== undefined
        ? { entry: number, hostId: host.hostId }
        : { entry: entry.entry, hostId: this.#options.config.hostId };
    return { ...place, needsConversion: needsConversion(entry.id, entry.adjustmentsHash) };
  }

  /** Updates remembered addresses for any mirror host matching `updates` and wakes retries. */
  updateHostAddresses(updates: readonly HostAddressUpdate[]): void {
    const byId = new Map(updates.map((update) => [update.hostId, update]));
    let changed = false;
    this.#otherHosts = this.#otherHosts.map((host) => {
      const update = byId.get(host.hostId);
      if (!update || hasSameEndpoint(host, update)) {
        return host;
      }
      changed = true;
      return { ...host, addresses: { ...update.addresses }, port: update.port };
    });
    if (changed && this.#lookingForOther && !this.#otherHost) {
      this.#retryImmediately = true;
      this.#wakeRetry?.();
    }
  }

  close(): void {
    this.#stopListening();
    this.#stopUsingOther();
  }

  #stopUsingOther(): void {
    this.#lookingForOther?.abort();
    this.#lookingForOther = null;
    this.#wakeRetry = null;
    this.#retryImmediately = false;
    this.#setOtherHost(null);
  }

  #lookForOther(): void {
    if (this.#lookingForOther || this.#otherHosts.length === 0) {
      return;
    }
    this.#lookingForOther = new AbortController();
    this.#keepOneConnected(this.#lookingForOther.signal).catch((error: unknown) => {
      log('stopped looking for another host: %s', errorMessage(error));
    });
  }

  /** Uses the first of the other hosts that answers, and the next one when it goes away. */
  async #keepOneConnected(signal: AbortSignal): Promise<void> {
    while (!signal.aborted) {
      this.#retryImmediately = false;
      const otherHosts = this.#otherHosts;
      for (const host of otherHosts) {
        // One at a time, as one is enough.
        // eslint-disable-next-line no-await-in-loop
        await this.#useWhileConnected(host, signal).catch((error: unknown) => {
          log('%s can’t stand in: %s', host.displayName, errorMessage(error));
        });
      }
      if (this.#retryImmediately) {
        continue;
      }
      await waitWithBackoff({
        delayMs: this.#retryMs,
        registerWake: (wake) => {
          this.#wakeRetry = wake;
        },
        signal,
      });
    }
  }

  async #useWhileConnected(host: OtherHost, signal: AbortSignal): Promise<void> {
    const { clientIdentity, config } = this.#options;
    const client = await connectToHostOrigins({
      clientIdentity: clientIdentity ?? (await readClientIdentityFile(config.identityFile)),
      config: host,
      connect: this.#connect,
      connectTimeoutMs: CONNECT_TIMEOUT_MS,
      signal,
    });
    try {
      const request = { client, requestTimeoutMs: REQUEST_TIMEOUT_MS, signal };
      await verifyHostCapabilities({ ...request, config });
      const events = await openHostEventStream(request);
      this.#setOtherHost({
        client,
        displayName: host.displayName,
        hostId: host.hostId,
        numbersOf: (entries) => askForNumbers(client, entries),
      });
      // Its events aren't needed; they end when the connection does.
      for await (const event of events) {
        log('%s from %s', event.kind, host.displayName);
      }
    } finally {
      if (this.#otherHost?.client === client) {
        this.#setOtherHost(null);
      }
      await client.close();
    }
  }

  #setOtherHost(host: ReadableHost | null): void {
    if (this.#otherHost !== host) {
      this.#otherHost = host;
      this.#otherHostListeners.tell();
    }
  }
}
