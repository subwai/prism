import type { PackIndex } from '#thumbnails/pack/open';
import { listPacks, type PackRecord } from '#thumbnails/pack/queries';
import { LRUCache } from 'lru-cache';
import { type FileHandle, open, readdir, rm, stat } from 'node:fs/promises';
import path from 'node:path';

const PACK_FILE_PATTERN = /^(?<id>\d+)\.pack$/u;

/** One open read-only pack handle tracked so LRU eviction never closes a handle mid-read. */
interface OpenPackHandle {
  packId: number;
  handle: FileHandle;
  /** Number of slice reads currently using this handle. */
  activeReads: number;
  /** True once evicted or retired so the last finishing read closes the handle. */
  closing: boolean;
  /** Resolves once the underlying file handle has closed. */
  closed: Promise<void> | undefined;
  /** Callbacks notified once active reads drain to zero and the handle closes. */
  idleWaiters: (() => void)[];
}

/** Whether `error` reports a missing file or folder (`ENOENT`). */
export function isMissing(error: unknown): boolean {
  return error instanceof Error && 'code' in error && error.code === 'ENOENT';
}

/** Full path of pack file `packId` inside `directory`. */
export function packFilePath(directory: string, packId: number): string {
  return path.join(directory, `${String(packId).padStart(6, '0')}.pack`);
}

function parsePackFileId(name: string): number | undefined {
  const idText = PACK_FILE_PATTERN.exec(name)?.groups?.id;
  if (!idText) {
    return undefined;
  }
  const id = Number(idText);
  return Number.isSafeInteger(id) && id > 0 ? id : undefined;
}

/** Opens pack `packId` for random-position appends, creating the file if missing. */
export async function openPackForWrite(directory: string, packId: number): Promise<FileHandle> {
  const file = packFilePath(directory, packId);
  try {
    return await open(file, 'r+');
  } catch (error) {
    if (!isMissing(error)) {
      throw error;
    }
    return open(file, 'w+');
  }
}

/** Writes all bytes of `data` at explicit `position`, looping over short writes. */
export async function writeAll(
  handle: FileHandle,
  data: Uint8Array,
  position: number,
): Promise<void> {
  let written = 0;
  while (written < data.byteLength) {
    const { bytesWritten } = await handle.write(
      data,
      written,
      data.byteLength - written,
      position + written,
    );
    if (bytesWritten === 0) {
      throw new Error('Failed to write thumbnail bytes to pack file.');
    }
    written += bytesWritten;
  }
}

/** Reads exactly `length` bytes starting at `position`, throwing if the pack ended early. */
export async function readExact(
  handle: FileHandle,
  position: number,
  length: number,
  packId: number,
): Promise<Uint8Array> {
  const buffer = Buffer.allocUnsafe(length);
  let totalRead = 0;
  while (totalRead < length) {
    const { bytesRead } = await handle.read(
      buffer,
      totalRead,
      length - totalRead,
      position + totalRead,
    );
    if (bytesRead === 0) {
      throw new Error(
        `Unexpected end of thumbnail pack ${packId} at offset ${position + totalRead} (expected ${length} bytes).`,
      );
    }
    totalRead += bytesRead;
  }
  return new Uint8Array(buffer.buffer, buffer.byteOffset, buffer.byteLength);
}

/**
 * Reconciles pack files on disk with SQLite on startup:
 * - Truncates any trailing uncommitted bytes past `byteLength` left by an interrupted append.
 * - Removes orphan `.pack` files created on disk before their `packs` row committed.
 */
export async function recoverPackFiles(directory: string, db: PackIndex): Promise<void> {
  const tracked = new Map<number, PackRecord>(listPacks(db).map((pack) => [pack.id, pack]));
  const names = await readdir(directory).catch(() => []);
  for (const name of names) {
    const id = parsePackFileId(name);
    if (id !== undefined && !tracked.has(id)) {
      await rm(path.join(directory, name), { force: true });
    }
  }
  for (const pack of tracked.values()) {
    const file = packFilePath(directory, pack.id);
    const info = await stat(file).catch(() => null);
    if (info && info.size > pack.byteLength) {
      const handle = await open(file, 'r+');
      try {
        await handle.truncate(pack.byteLength);
      } finally {
        await handle.close();
      }
    }
  }
}

/**
 * Bounded LRU pool of read-only pack file handles. Keeps hot pack files open for ~1–2 ms slice
 * reads while never closing an evicted handle until every in-flight read on it finishes.
 */
export class PackReadPool {
  readonly #directory: string;
  readonly #cache: LRUCache<number, OpenPackHandle>;
  /** Single-flight opens so concurrent reads of a cold pack open one descriptor. */
  readonly #opening = new Map<number, Promise<OpenPackHandle>>();
  /** Evicted or retired handles waiting for active reads to finish before closing. */
  readonly #draining = new Set<OpenPackHandle>();
  #closed = false;

  constructor(directory: string, maxOpenPacks: number) {
    this.#directory = directory;
    this.#cache = new LRUCache<number, OpenPackHandle>({
      dispose: (entry) => {
        this.#retire(entry);
      },
      max: maxOpenPacks,
    });
  }

  /** Reads `[offset, offset + length]` from pack `packId`. */
  async readSlice(packId: number, offset: number, length: number): Promise<Uint8Array> {
    if (length === 0) {
      return new Uint8Array(0);
    }
    const entry = await this.#acquire(packId);
    try {
      return await readExact(entry.handle, offset, length, packId);
    } finally {
      entry.activeReads -= 1;
      if (entry.closing && entry.activeReads === 0) {
        this.#finishClose(entry);
      }
    }
  }

  /** Evicts `packId` from the cache and waits until its descriptors close (required on Windows before unlink). */
  async evict(packId: number): Promise<void> {
    const opening = this.#opening.get(packId);
    if (opening) {
      await opening.catch(() => null);
    }
    const cached = this.#cache.peek(packId);
    if (cached) {
      this.#cache.delete(packId);
    }
    const draining = [...this.#draining].filter((entry) => entry.packId === packId);
    if (draining.length > 0) {
      await Promise.allSettled(draining.map((entry) => this.#waitClosed(entry)));
    }
  }

  /** Closes every open read handle once all in-flight reads settle. */
  async close(): Promise<void> {
    this.#closed = true;
    if (this.#opening.size > 0) {
      await Promise.allSettled(this.#opening.values());
    }
    this.#cache.clear();
    await Promise.allSettled([...this.#draining].map((entry) => this.#waitClosed(entry)));
  }

  /**
   * Acquires a handle for `packId` with `activeReads` already incremented for the caller, so
   * concurrent LRU eviction or `close()` cannot close the descriptor before `readExact` starts.
   */
  async #acquire(packId: number): Promise<OpenPackHandle> {
    for (;;) {
      if (this.#closed) {
        throw new Error('Packed thumbnail store is closed.');
      }
      const cached = this.#cache.get(packId);
      if (cached && !cached.closing) {
        cached.activeReads += 1;
        return cached;
      }
      const pending = this.#opening.get(packId);
      if (pending) {
        const entry = await pending;
        if (!entry.closing && !this.#closed) {
          entry.activeReads += 1;
          return entry;
        }
        // Retired while waiting on the shared open; retry so we get an open handle (or fail if closed).
        continue;
      }
      const opening = this.#openPack(packId);
      this.#opening.set(packId, opening);
      try {
        return await opening;
      } finally {
        this.#opening.delete(packId);
      }
    }
  }

  async #openPack(packId: number): Promise<OpenPackHandle> {
    const handle = await open(packFilePath(this.#directory, packId), 'r');
    if (this.#closed) {
      await handle.close();
      throw new Error('Packed thumbnail store is closed.');
    }
    // Reserve activeReads = 1 for the initiating caller before caching so immediate LRU eviction
    // defers closing until that caller's read completes.
    const entry: OpenPackHandle = {
      activeReads: 1,
      closed: undefined,
      closing: false,
      handle,
      idleWaiters: [],
      packId,
    };
    this.#cache.set(packId, entry);
    return entry;
  }

  #retire(entry: OpenPackHandle): void {
    if (entry.closing) {
      return;
    }
    entry.closing = true;
    this.#draining.add(entry);
    if (entry.activeReads === 0) {
      this.#finishClose(entry);
    }
  }

  #finishClose(entry: OpenPackHandle): void {
    if (entry.closed) {
      return;
    }
    entry.closed = entry.handle
      .close()
      .catch(() => null)
      .then(() => {
        this.#draining.delete(entry);
        for (const resolve of entry.idleWaiters.splice(0)) {
          resolve();
        }
      });
  }

  async #waitClosed(entry: OpenPackHandle): Promise<void> {
    if (entry.closed) {
      await entry.closed;
      return;
    }
    await new Promise<void>((resolve) => {
      if (entry.closed) {
        resolve();
        return;
      }
      entry.idleWaiters.push(resolve);
      if (entry.activeReads === 0) {
        this.#finishClose(entry);
      }
    });
    await entry.closed;
  }
}
