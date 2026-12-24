import {
  loadPersistedSnapshot,
  newSnapshotFileName,
  writePersistedSnapshotMeta,
} from '#snapshots/snapshot-files';
import { buildSnapshotFromFile } from '@prism/catalog';
import { debug, errorMessage } from '@prism/shared';
import { hashSnapshotFile, SNAPSHOT_FORMAT_VERSION, type SnapshotMetadata } from '@prism/sync';
import { mkdir, rm } from 'node:fs/promises';
import path from 'node:path';

const log = debug('host:snapshots');

/** Default interval between scheduled background snapshot rebuilds (15 minutes). */
const DEFAULT_SNAPSHOT_INTERVAL_MS = 15 * 60_000;

interface ActiveSnapshot {
  activeReaders: number;
  filePath: string;
  metadata: SnapshotMetadata;
  retired: boolean;
  schemaVersion: number;
}

/** Borrowed snapshot handle whose underlying `.zst` file stays alive until `release()` is called. */
export interface SnapshotLease {
  filePath: string;
  metadata: SnapshotMetadata;
  release: () => void;
  schemaVersion: number;
}

/** Options for creating a `SnapshotManager`. */
export interface SnapshotManagerOptions {
  catalogFile: string;
  flushCatalog: () => Promise<void>;
  getCatalogState: () => Promise<{ changeNumber: number; epoch: string } | null>;
  libraryId: string;
  nowMs?: () => number;
  onBuildingChanged?: (building: boolean) => void;
  snapshotsDir: string;
  snapshotIntervalMs?: number;
}

/**
 * Builds and serves compressed zstd catalog snapshots from `<dataDir>/snapshots/` via
 * `VACUUM INTO` + streaming Node zstd, refcounting active downloads so rebuilds never disturb
 * in-flight transfers.
 */
export class SnapshotManager {
  readonly #options: SnapshotManagerOptions;
  readonly #nowMs: () => number;
  readonly #intervalMs: number;
  #current: ActiveSnapshot | null = null;
  #building: Promise<ActiveSnapshot> | null = null;
  #timer: ReturnType<typeof setInterval> | null = null;
  #closed = false;

  constructor(options: SnapshotManagerOptions) {
    this.#options = options;
    this.#nowMs = options.nowMs ?? Date.now;
    this.#intervalMs = options.snapshotIntervalMs ?? DEFAULT_SNAPSHOT_INTERVAL_MS;
  }

  /** Whether a background or on-demand `VACUUM INTO` + zstd build is running now. */
  get isBuilding(): boolean {
    return this.#building !== null;
  }

  /** Metadata of the most recently built snapshot, or `null` before the first build. */
  get latestMetadata(): SnapshotMetadata | null {
    return this.#current?.metadata ?? null;
  }

  /** Loads any valid persisted snapshot from disk, cleans orphans, and starts the schedule timer. */
  async start(): Promise<void> {
    await mkdir(this.#options.snapshotsDir, { recursive: true });
    const state = await this.#options.getCatalogState();
    const persisted = await loadPersistedSnapshot({
      expectedEpoch: state?.epoch ?? null,
      libraryId: this.#options.libraryId,
      snapshotsDir: this.#options.snapshotsDir,
    });
    if (persisted) {
      this.#current = { ...persisted, activeReaders: 0, retired: false };
    }
    if (!this.#closed && this.#intervalMs > 0) {
      this.#timer = setInterval(() => {
        this.rebuildIfChanged().catch((error: unknown) => {
          log('scheduled snapshot rebuild failed: %s', errorMessage(error));
        });
      }, this.#intervalMs);
      this.#timer.unref();
    }
  }

  /** Returns current snapshot metadata, building one on demand if none exists or epoch rotated. */
  async ensureMetadata(): Promise<SnapshotMetadata> {
    return (await this.#ensureActiveSnapshot()).metadata;
  }

  /** Acquires a refcounted lease on the current snapshot file; callers must call `release()`. */
  async acquireSnapshot(): Promise<SnapshotLease> {
    const active = await this.#ensureActiveSnapshot();
    active.activeReaders += 1;
    let released = false;
    return {
      filePath: active.filePath,
      metadata: active.metadata,
      release: () => {
        if (released) {
          return;
        }
        released = true;
        active.activeReaders = Math.max(0, active.activeReaders - 1);
        if (active.retired && active.activeReaders === 0) {
          rm(active.filePath, { force: true }).catch(() => null);
        }
      },
      schemaVersion: active.schemaVersion,
    };
  }

  /** Builds a fresh snapshot immediately (or joins an in-flight build). */
  async buildNow(): Promise<SnapshotMetadata> {
    return (await this.#runBuild()).metadata;
  }

  /** Rebuilds the snapshot only if none exists yet or the catalog has newer changes. */
  async rebuildIfChanged(): Promise<SnapshotMetadata | null> {
    if (this.#closed) {
      return null;
    }
    const state = await this.#options.getCatalogState();
    if (!state) {
      return null;
    }
    if (
      this.#current &&
      this.#current.metadata.catalogEpoch === state.epoch &&
      this.#current.metadata.changeNumber >= state.changeNumber
    ) {
      return this.#current.metadata;
    }
    return this.buildNow();
  }

  /** Stops the scheduled timer and waits for any in-flight build to settle. */
  async close(): Promise<void> {
    this.#closed = true;
    if (this.#timer) {
      clearInterval(this.#timer);
      this.#timer = null;
    }
    if (this.#building) {
      await this.#building.catch(() => null);
    }
  }

  async #ensureActiveSnapshot(): Promise<ActiveSnapshot> {
    if (this.#current) {
      const state = await this.#options.getCatalogState();
      if (!state || this.#current.metadata.catalogEpoch === state.epoch) {
        return this.#current;
      }
    }
    return this.#runBuild();
  }

  #runBuild(): Promise<ActiveSnapshot> {
    if (this.#building) {
      return this.#building;
    }
    if (this.#closed) {
      return Promise.reject(new Error('Snapshot manager is closed.'));
    }

    const buildPromise = this.#buildFreshSnapshot().finally(() => {
      if (this.#building === buildPromise) {
        this.#building = null;
        this.#options.onBuildingChanged?.(false);
      }
    });
    this.#building = buildPromise;
    this.#options.onBuildingChanged?.(true);
    return buildPromise;
  }

  async #buildFreshSnapshot(): Promise<ActiveSnapshot> {
    await this.#options.flushCatalog();
    await mkdir(this.#options.snapshotsDir, { recursive: true });

    const fileName = newSnapshotFileName();
    const outputFile = path.join(this.#options.snapshotsDir, fileName);

    let built;
    let sha256: string;
    try {
      built = await buildSnapshotFromFile(this.#options.catalogFile, { outputFile });
      sha256 = await hashSnapshotFile(outputFile);
    } catch (error) {
      await rm(outputFile, { force: true }).catch(() => null);
      throw error;
    }

    const metadata: SnapshotMetadata = {
      catalogEpoch: built.epoch,
      changeNumber: built.changeNumber,
      compressedBytes: built.compressedBytes,
      compression: 'zstd',
      createdMs: this.#nowMs(),
      formatVersion: SNAPSHOT_FORMAT_VERSION,
      libraryId: this.#options.libraryId,
      migrations: built.migrations,
      rawBytes: built.rawBytes,
      sha256,
    };
    await writePersistedSnapshotMeta(this.#options.snapshotsDir, {
      fileName,
      metadata,
      schemaVersion: built.schemaVersion,
    });

    const next: ActiveSnapshot = {
      activeReaders: 0,
      filePath: outputFile,
      metadata,
      retired: false,
      schemaVersion: built.schemaVersion,
    };
    const previous = this.#current;
    this.#current = next;
    if (previous) {
      previous.retired = true;
      if (previous.activeReaders === 0) {
        await rm(previous.filePath, { force: true }).catch(() => null);
      }
    }

    log(
      'built snapshot epoch=%s change=%d raw=%dB zstd=%dB',
      metadata.catalogEpoch,
      metadata.changeNumber,
      metadata.rawBytes,
      metadata.compressedBytes,
    );
    return next;
  }
}
