import { isInAddedFilesFolder } from '#photos/host-worker/added-files';
import type { HostCatalogStore } from '#photos/host-worker/catalog-store';
import type { OutboxSummary, SettledAdd } from '@prism/catalog';
import {
  debug,
  errorMessage,
  JoinableRun,
  Listeners,
  type OutboxActivity,
  type OutboxWait,
} from '@prism/shared';
import {
  exchangeNotes,
  type ExchangeOutbox,
  type NoteWait,
  type SyncTransportClient,
  SyncTransportError,
  uploadFile,
} from '@prism/sync';
import { rm } from 'node:fs/promises';
import path from 'node:path';

const log = debug('host-worker:outbox');

/** How long to wait before looking again while the host is busy with this Mac's notes. */
const BUSY_LOOK_MS = 1000;
/** How long to wait before looking again while the notes wait for something slower: an owner, say. */
const WAITING_LOOK_MS = 15_000;
const REQUEST_TIMEOUT_MS = 60_000;
/** How many added files to look at for uploading in one go. */
const UPLOAD_BATCH = 8;

/** What the outbox sync works with. */
export interface OutboxSyncOptions {
  catalogStore: HostCatalogStore;
  /** The worker's connection to the host, or `null` while it is offline. */
  getClient: () => SyncTransportClient | null;
  /** Whether the connected host takes notes: a primary that reads this build's notes. */
  hostTakesNotes: () => boolean;
  /** Where added files wait on this Mac; nothing outside it is ever deleted. */
  addedFilesFolder: string;
  /** Keeps a filed added file as a pinned copy rather than deleting it; says whether it did. */
  keepAddedFile: (add: SettledAdd) => Promise<boolean>;
  lookDelaysMs?: { busy: number; waiting: number };
}

/** Why the next note waits, in the words the window shows; `null` if none waits. */
function outboxWaitOf(wait: NoteWait): OutboxWait | null {
  switch (wait.kind) {
    case 'nothing-waiting':
    case 'in-turn':
    case 'waiting-for-earlier': {
      return { kind: 'applying' };
    }
    case 'waiting-for-owner': {
      return { itemCount: wait.itemCount, kind: 'waiting-for-owner' };
    }
    case 'clock-too-far-ahead': {
      return { kind: 'clock-too-far-ahead' };
    }
    case 'waiting-for-upload': {
      return { kind: 'uploading' };
    }
    case 'library-offline': {
      return { kind: 'library-offline' };
    }
    case 'writing-paused': {
      return { kind: 'writing-paused' };
    }
    case 'failed': {
      return { detail: wait.detail, kind: 'refused' };
    }
    default: {
      return wait satisfies never;
    }
  }
}

/** The outbox in the host library's catalog, as an exchange with the host uses it. */
function exchangeOutboxOf(catalogStore: HostCatalogStore): ExchangeOutbox {
  return {
    noteResultsThrough: () =>
      catalogStore.withCatalog((catalog) => catalog.call('noteResultsThrough')),
    notesToSend: (options) =>
      catalogStore.withCatalog((catalog) => catalog.call('notesToSend', options)),
    recordNoteResults: (results) =>
      catalogStore.withCatalog((catalog) => catalog.call('recordNoteResults', results)),
  };
}

/**
 * Why an exchange with the host failed: the host refused it, such as a device made a viewer, or
 * the host couldn't be reached.
 */
function waitAfterError(error: unknown): OutboxWait {
  if (error instanceof SyncTransportError && error.status !== undefined && error.status < 500) {
    return { detail: error.message, kind: 'refused' };
  }
  return { kind: 'host-offline' };
}

/**
 * Sends a host library's outbox to the primary host while it can be reached: notes in order,
 * then the files added on this Mac, and records what the host did with each. Runs whenever a note
 * is added or the host comes back, and looks again on a timer while notes wait. Nothing the
 * window shows waits on it.
 */
export class OutboxSync {
  readonly #options: OutboxSyncOptions;
  readonly #run = new JoinableRun(() => this.#lookWhileAsked());
  readonly #listeners = new Listeners();
  /** The last note sent on this connection; the host keeps what it got, so it isn't sent again. */
  #sentThrough = 0;
  #isAsked = false;
  #isClosed = false;
  #summary: OutboxSummary | null = null;
  #wait: OutboxWait | null = null;
  #lookTimer: ReturnType<typeof setTimeout> | undefined;

  constructor(options: OutboxSyncOptions) {
    this.#options = options;
  }

  /** What waits in the outbox, for the activity panel; `null` until counted. */
  activity(): OutboxActivity | null {
    const summary = this.#summary;
    if (!summary) {
      return null;
    }
    return {
      setAsideEdits: summary.setAsideNotes,
      wait: summary.waitingNotes > 0 ? this.#wait : null,
      waitingAddBytes: summary.waitingAddBytes,
      waitingAdds: summary.waitingAdds,
      waitingEdits: summary.waitingNotes,
    };
  }

  onChange(listener: () => void): () => void {
    return this.#listeners.add(listener);
  }

  /** Looks at the outbox soon: sends what waits, if the host can be reached. */
  wake(): void {
    if (this.#isClosed) {
      return;
    }
    this.#isAsked = true;
    this.#run.run().catch((error: unknown) => log('outbox sync failed: %s', errorMessage(error)));
  }

  /** A new connection to the host: send everything not yet confirmed again, from the start. */
  connected(): void {
    this.#sentThrough = 0;
    this.wake();
  }

  /**
   * After the catalog caught up with the host: lets go of the added files it now holds, and counts
   * again what waits. A file in a pinned folder becomes the copy of its original instead.
   */
  async catalogUpdated(): Promise<void> {
    const settled = await this.#options.catalogStore.withCatalog((catalog) =>
      catalog.call('dropSettledAdds'),
    );
    for (const add of settled) {
      const { addedFilesFolder, keepAddedFile } = this.#options;
      if (!(isInAddedFilesFolder(addedFilesFolder, add.localPath) && (await keepAddedFile(add)))) {
        await this.#deleteAddedFiles([add.localPath]);
      }
    }
    await this.#countWaiting();
  }

  /** Waits for the look under way, if any; for tests. */
  async whenIdle(): Promise<void> {
    await this.#run.underWay;
  }

  close(): void {
    this.#isClosed = true;
    clearTimeout(this.#lookTimer);
  }

  async #lookWhileAsked(): Promise<void> {
    while (this.#isAsked && !this.#isClosed) {
      this.#isAsked = false;
      clearTimeout(this.#lookTimer);
      await this.#look();
    }
  }

  /** One look: send what waits, record the answers, and plan the next look. */
  async #look(): Promise<void> {
    await this.#countWaiting();
    if (!this.#summary || this.#summary.waitingNotes === 0) {
      this.#setWait(null);
      return;
    }
    const client = this.#options.getClient();
    if (!client) {
      // The sync client's reconnect calls `connected` once the host is back.
      this.#setWait({ kind: 'host-offline' });
      return;
    }
    if (!this.#options.hostTakesNotes()) {
      this.#setWait({
        detail: 'This host no longer takes edits. They wait here for the library’s primary host.',
        kind: 'refused',
      });
      return;
    }
    try {
      this.#setWait(await this.#exchange(client));
    } catch (error) {
      log('outbox exchange failed: %s', errorMessage(error));
      this.#setWait(waitAfterError(error));
    }
    await this.#countWaiting();
    this.#planNextLook();
  }

  /** Sends the notes, uploads the files the host waits for, and says why the rest still wait. */
  async #exchange(client: SyncTransportClient): Promise<OutboxWait | null> {
    const exchange = await exchangeNotes({
      client,
      outbox: exchangeOutboxOf(this.#options.catalogStore),
      sentThrough: this.#sentThrough,
      timeoutMs: REQUEST_TIMEOUT_MS,
    });
    this.#sentThrough =
      exchange.waiting.kind === 'waiting-for-earlier'
        ? exchange.waiting.missingFrom - 1
        : exchange.sentThrough;
    await this.#deleteAddedFiles(exchange.unneededFiles);
    if (exchange.refused) {
      return { detail: exchange.refused.detail, kind: 'refused' };
    }
    const uploadProblem = await this.#uploadWaitingFiles(client);
    return uploadProblem ?? outboxWaitOf(exchange.waiting);
  }

  /**
   * Uploads the files added on this Mac that the host hasn't filed, oldest first; each resumes
   * where the host's copy ends. Returns why one couldn't go, if one couldn't.
   */
  async #uploadWaitingFiles(client: SyncTransportClient): Promise<OutboxWait | null> {
    const adds = await this.#options.catalogStore.withCatalog((catalog) =>
      catalog.call('addsToUpload', UPLOAD_BATCH),
    );
    for (const add of adds) {
      const end = await uploadFile({
        client,
        file: { contentHash: add.contentHash, localPath: add.localPath, sizeBytes: add.size },
        timeoutMs: REQUEST_TIMEOUT_MS,
      });
      if (end.kind === 'wrong-hash') {
        return {
          detail: 'A photo added on this Mac changed while it waited to upload.',
          kind: 'refused',
        };
      }
    }
    return null;
  }

  #planNextLook(): void {
    const waiting = this.#summary?.waitingNotes ?? 0;
    const wait = this.#wait;
    if (this.#isClosed || waiting === 0 || wait?.kind === 'host-offline') {
      return;
    }
    const delays = this.#options.lookDelaysMs ?? { busy: BUSY_LOOK_MS, waiting: WAITING_LOOK_MS };
    const isBusy = wait?.kind === 'applying' || wait?.kind === 'uploading';
    this.#lookTimer = setTimeout(() => this.wake(), isBusy ? delays.busy : delays.waiting);
    this.#lookTimer.unref();
  }

  async #countWaiting(): Promise<void> {
    this.#summary = await this.#options.catalogStore.withCatalog((catalog) =>
      catalog.call('outboxSummary'),
    );
    this.#listeners.tell();
  }

  #setWait(wait: OutboxWait | null): void {
    this.#wait = wait;
    this.#listeners.tell();
  }

  /** Deletes added files the host has filed, or will never file; only from their own folder. */
  async #deleteAddedFiles(files: string[]): Promise<void> {
    for (const file of files) {
      if (isInAddedFilesFolder(this.#options.addedFilesFolder, file)) {
        await rm(path.resolve(file), { force: true });
      }
    }
  }
}
