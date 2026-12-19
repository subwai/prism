import { flushFile } from '#notes/uploads/flush-file';
import { appendHashed, type HashedLength, hashFileStart } from '#notes/uploads/hashed-append';
import { isNotFound, MINIMUM_FREE_BYTES, readFreeBytes } from '@prism/library';
import { OneAfterAnotherPerKey } from '@prism/shared';
import {
  BlockHasher,
  encodeBlockHashTable,
  hasBlockHashTable,
  type UploadName,
  type UploadState,
} from '@prism/sync';
import { LRUCache } from 'lru-cache';
import { mkdir, readdir, rename, rm, stat } from 'node:fs/promises';
import path from 'node:path';
import type { Readable } from 'node:stream';

// Uploads arrive into one staging folder, a file per upload named by its content hash and size,
// so a cut-off upload carries on where it stopped, and two devices sending the same file add to
// one copy instead of two. A file there is either:
//
// - `<algorithm>-<hex>-<size>.part`, still arriving. It holds exactly the bytes taken so far:
//   a request that fails midway is cut back to its last whole write.
// - `<algorithm>-<hex>-<size>`, complete, its hash checked against its name, and flushed to disk.
//   It waits there for the filer to move it into the library.
//
// The hash is worked out as bytes arrive, so checking a complete upload needs no second read.
// The hasher of each recent upload is kept in memory between its requests; one that was dropped,
// or lost to a restart, is worked out again by reading what the staging file holds.
//
// Requests for one upload take turns, so two never write into one file at once. Files left too
// long are removed by `removeStale`, which the owner runs at start and now and then.

/** How a request that sent bytes for an upload ended, beyond the states devices see. */
export type ReceiveResult =
  | UploadState
  | { kind: 'low-on-space'; freeBytes: number; neededBytes: number }
  | { kind: 'too-many-bytes'; receivedBytes: number };

/** What `UploadStaging` needs; every option but `folder` has a default. */
export interface UploadStagingOptions {
  /** The staging folder, on the library's own disk. Made when the first upload arrives. */
  folder: string;
  minimumFreeBytes?: number;
  partialLifetimeMs?: number;
  verifiedLifetimeMs?: number;
  nowMs?: () => number;
}

/**
 * A day: a device that lost its connection midway is back within one, or else sends the file
 * again from the start, which it still holds in its outbox.
 */
const PARTIAL_LIFETIME_MS = 24 * 60 * 60 * 1000;

/**
 * A week: a complete upload waits only for its add note to be applied, which comes with it or
 * shortly after; one that waits longer was given up on, and its device still holds the file.
 */
const VERIFIED_LIFETIME_MS = 7 * 24 * 60 * 60 * 1000;

/**
 * How many uploads' hashers are kept between requests. Each is a few hundred bytes; an upload
 * whose hasher was dropped reads its staging file once to work it out again.
 */
const KEPT_HASHERS = 64;

const PART_SUFFIX = '.part';
const STAGED_NAME_PATTERN = /^[a-z0-9-]+-[0-9a-f]+-\d+(?:\.part)?$/u;

/** A complete, checked staging file, plus its encoded 4 MiB block-hash table when over 16 MiB. */
export interface VerifiedUpload {
  file: string;
  /** Encoded 4 MiB block-hash table if over 16 MiB, `null` if smaller, `undefined` after restart. */
  blockTable: Uint8Array | null | undefined;
}

/** The name of the upload's staging file, without the `.part` it has while still arriving. */
function stagedNameOf(upload: UploadName): string {
  return `${upload.contentHash.replace(':', '-')}-${upload.sizeBytes}`;
}

/** A file's size, or `null` if it isn't there. */
async function sizeOrNull(file: string): Promise<number | null> {
  try {
    return (await stat(file)).size;
  } catch (error) {
    if (isNotFound(error)) {
      return null;
    }
    throw error;
  }
}

/** Uploads on their way in, held in one folder until they are filed; see the top of this file. */
export class UploadStaging {
  readonly folder: string;
  readonly #minimumFreeBytes: number;
  readonly #partialLifetimeMs: number;
  readonly #verifiedLifetimeMs: number;
  readonly #nowMs: () => number;
  readonly #turns = new OneAfterAnotherPerKey<string>();
  readonly #hashers = new LRUCache<string, HashedLength>({ max: KEPT_HASHERS });
  /** Encoded block-hash tables kept from verified >16 MiB uploads until the filer saves them. */
  readonly #verifiedTables = new LRUCache<string, Uint8Array>({ max: KEPT_HASHERS });

  constructor({
    folder,
    minimumFreeBytes = MINIMUM_FREE_BYTES,
    partialLifetimeMs = PARTIAL_LIFETIME_MS,
    verifiedLifetimeMs = VERIFIED_LIFETIME_MS,
    nowMs = Date.now,
  }: UploadStagingOptions) {
    this.folder = folder;
    this.#minimumFreeBytes = minimumFreeBytes;
    this.#partialLifetimeMs = partialLifetimeMs;
    this.#verifiedLifetimeMs = verifiedLifetimeMs;
    this.#nowMs = nowMs;
  }

  /** How much of `upload` is here. */
  state(upload: UploadName): Promise<UploadState> {
    const name = stagedNameOf(upload);
    return this.#turns.run(name, () => this.#stateOf(name));
  }

  /**
   * Takes `body` as the bytes of `upload` from `offset` on, keeping every whole write that
   * arrived even if the request is cut off, and checks the hash once the last byte is in.
   */
  receive(upload: UploadName, request: { offset: number; body: Readable }): Promise<ReceiveResult> {
    const name = stagedNameOf(upload);
    return this.#turns.run(name, async () => {
      const state = await this.#stateOf(name);
      if (state.kind !== 'receiving') {
        return state;
      }
      if (request.offset !== state.receivedBytes) {
        return { kind: 'wrong-offset', receivedBytes: state.receivedBytes };
      }
      const room = await this.#checkRoom(upload.sizeBytes - state.receivedBytes);
      if (room) {
        return room;
      }
      const { hashed, kind } = await this.#append(name, upload, request.body);
      if (kind === 'too-many-bytes') {
        return { kind, receivedBytes: hashed.byteCount };
      }
      if (hashed.byteCount < upload.sizeBytes) {
        return { kind: 'receiving', receivedBytes: hashed.byteCount };
      }
      return this.#check(name, upload, hashed.hasher);
    });
  }

  /** The complete, checked staging file of `upload`, or `null` if it isn't here. */
  verifiedFile(upload: UploadName): Promise<VerifiedUpload | null> {
    const name = stagedNameOf(upload);
    return this.#turns.run(name, async () => {
      const file = path.join(this.folder, name);
      if ((await sizeOrNull(file)) === null) {
        return null;
      }
      return {
        blockTable: hasBlockHashTable(upload.sizeBytes) ? this.#verifiedTables.get(name) : null,
        file,
      };
    });
  }

  /** Removes whatever is here of `upload`. */
  discard(upload: UploadName): Promise<void> {
    const name = stagedNameOf(upload);
    return this.#turns.run(name, () => this.#remove(name));
  }

  /**
   * Removes partial uploads that went too long without a byte, complete ones that waited too
   * long to be filed, and anything else in the folder. Returns how many files it removed.
   */
  async removeStale(): Promise<number> {
    const names = await readdir(this.folder).catch((error: unknown) => {
      if (isNotFound(error)) {
        return [];
      }
      throw error;
    });
    let removed = 0;
    for (const fileName of names) {
      const name = fileName.endsWith(PART_SUFFIX)
        ? fileName.slice(0, -PART_SUFFIX.length)
        : fileName;
      // Taken in turn with the upload's requests, so a file is never removed mid-write.
      // oxlint-disable-next-line no-await-in-loop -- one at a time keeps the disk calm
      if (await this.#turns.run(name, () => this.#removeIfStale(fileName))) {
        removed += 1;
      }
    }
    return removed;
  }

  async #stateOf(name: string): Promise<UploadState> {
    if ((await sizeOrNull(path.join(this.folder, name))) !== null) {
      return { kind: 'verified' };
    }
    const receivedBytes = (await sizeOrNull(this.#partFile(name))) ?? 0;
    return { kind: 'receiving', receivedBytes };
  }

  /** `null` if the disk has room for `remainingBytes` more, or else how short it is. */
  async #checkRoom(remainingBytes: number): Promise<ReceiveResult | null> {
    await mkdir(this.folder, { recursive: true });
    const neededBytes = remainingBytes + this.#minimumFreeBytes;
    const freeBytes = await readFreeBytes(this.folder);
    return freeBytes < neededBytes ? { freeBytes, kind: 'low-on-space', neededBytes } : null;
  }

  /** Appends `body` to the upload's `.part` file; see `hashed-append.ts`. */
  async #append(name: string, upload: UploadName, body: Readable) {
    const partFile = this.#partFile(name);
    const hashed = await this.#hasherFor(name, partFile);
    try {
      const appended = await appendHashed({
        body,
        file: partFile,
        hashed,
        maxBytes: upload.sizeBytes,
      });
      return { ...appended, hashed };
    } finally {
      this.#hashers.set(name, hashed);
    }
  }

  /** The upload's hasher, kept from its last request or worked out again from its `.part` file. */
  async #hasherFor(name: string, partFile: string): Promise<HashedLength> {
    const byteCount = (await sizeOrNull(partFile)) ?? 0;
    const kept = this.#hashers.get(name);
    if (kept && kept.byteCount === byteCount) {
      return kept;
    }
    const hasher = new BlockHasher();
    await hashFileStart(hasher, partFile, byteCount);
    return { byteCount, hasher };
  }

  /** Checks a complete upload's hash; flushes and renames on match, removes on mismatch. */
  async #check(name: string, upload: UploadName, hasher: BlockHasher): Promise<UploadState> {
    this.#hashers.delete(name);
    const partFile = this.#partFile(name);
    const { contentHash, table } = hasher.finish();
    if (contentHash !== upload.contentHash) {
      await rm(partFile, { force: true });
      return { kind: 'wrong-hash' };
    }
    await flushFile(partFile);
    await rename(partFile, path.join(this.folder, name));
    if (hasBlockHashTable(table.fileSizeBytes)) {
      this.#verifiedTables.set(name, encodeBlockHashTable(table));
    }
    return { kind: 'verified' };
  }

  async #removeIfStale(fileName: string): Promise<boolean> {
    const file = path.join(this.folder, fileName);
    const modifiedMs = await stat(file).then(
      (stats) => stats.mtimeMs,
      (error: unknown) => {
        if (isNotFound(error)) {
          return null;
        }
        throw error;
      },
    );
    if (modifiedMs === null) {
      return false;
    }
    const lifetimeMs = fileName.endsWith(PART_SUFFIX)
      ? this.#partialLifetimeMs
      : this.#verifiedLifetimeMs;
    const isStale = !STAGED_NAME_PATTERN.test(fileName) || this.#nowMs() - modifiedMs > lifetimeMs;
    if (isStale) {
      await rm(file, { force: true, recursive: true });
    }
    return isStale;
  }

  async #remove(name: string): Promise<void> {
    this.#hashers.delete(name);
    this.#verifiedTables.delete(name);
    await rm(this.#partFile(name), { force: true });
    await rm(path.join(this.folder, name), { force: true });
  }

  #partFile(name: string): string {
    return path.join(this.folder, `${name}${PART_SUFFIX}`);
  }
}
