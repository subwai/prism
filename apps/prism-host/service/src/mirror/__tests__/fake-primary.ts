import { signOwnersFirstRecord } from '#operations/__tests__/test-operations';
import {
  BlockHasher,
  encodeOperation,
  FileBytesRequestSchema,
  type FileState,
  generateDeviceIdentity,
  GonePathsRequestSchema,
  type HashedFileState,
  LibraryEntriesRequestSchema,
  type LibraryEntriesResponse,
  type LibraryEntry,
  OPERATION_API_PATHS,
  OPERATION_FORMAT_VERSION,
  type OperationChange,
  type OperationEntry,
  OperationPageRequestSchema,
  type SyncStreamResponse,
  type SyncTransportClient,
} from '@prism/sync';
import { Readable } from 'node:stream';
import { parse } from 'valibot';

// A primary that lives in memory, for tests of a mirror: a log, and files to serve bytes of.

export const LIBRARY_ID = 'library-1';
const PRIMARY_KEY = `sha256:${'a'.repeat(64)}`;

export const owner = {
  deviceId: 'owner-mac',
  identity: generateDeviceIdentity({ commonName: 'owner' }),
};
export const OWNERS = [
  { deviceId: owner.deviceId, publicKeyFingerprint: owner.identity.fingerprint },
];

/** A file's content as text, with the modified time the primary gives it. */
export interface FakeFile {
  content: string;
  modifiedTimeMs: number;
}

export function stateOf(file: FakeFile): HashedFileState {
  const bytes = Buffer.from(file.content);
  const hasher = new BlockHasher();
  hasher.update(bytes);
  return {
    contentHash: hasher.finish().contentHash,
    modifiedTimeMs: file.modifiedTimeMs,
    sizeBytes: bytes.length,
  };
}

/** A file as the target of a move, delete or Trash. */
export function targetOf(file: FakeFile): { file: FileState; kind: 'file' } {
  return { file: stateOf(file), kind: 'file' };
}

export class FakePrimary {
  /** The files it has now, by library path. */
  readonly files = new Map<string, FakeFile>();
  /** The folders it has now, by library path. */
  readonly folders = new Set<string>();
  /** Each request for a file's bytes, as its path and the ranges asked for. */
  readonly byteRequests: { path: string; ranges: { length: number; offset: number }[] }[] = [];
  /** The log's entry texts, in order. */
  readonly entryTexts: string[] = [];
  /** The status to answer a request for a path's bytes with, in place of the bytes. */
  readonly failingPaths = new Map<string, number>();
  /** The epoch it logs in, which goes up when an owner promotes a mirror. */
  epoch = 1;
  /** The oldest entry it says it still has. */
  oldestSequence = 1;
  /** How many entries its log had when a mirror began to list its files, or `null` for all. */
  loggedBeforeListing: number | null = null;
  /** How many pages of its files and folders to answer before failing. */
  listingPagesLeft = Number.POSITIVE_INFINITY;
  /** How many bytes to send of a file before cutting off, or `null` to send them all. */
  cutOffAfterBytes: number | null = null;
  peerFingerprint = PRIMARY_KEY;
  records = [signOwnersFirstRecord({ hostKey: PRIMARY_KEY, libraryId: LIBRARY_ID, owner })];
  readonly #hashes: string[] = [];

  /** Logs `change`, made a second after the one before unless `entry` says otherwise. */
  log(
    change: OperationChange,
    entry: Partial<Pick<OperationEntry, 'epoch' | 'recordedAtMs' | 'source'>> = {},
  ): void {
    const sequence = this.entryTexts.length + 1;
    const { entryText, hash } = encodeOperation({
      change,
      epoch: this.epoch,
      formatVersion: OPERATION_FORMAT_VERSION,
      previousHash: this.#hashes.at(-1) ?? null,
      primaryNumber: 1,
      recordedAtMs: sequence * 1000,
      sequence,
      source: 'prism',
      ...entry,
    });
    this.entryTexts.push(entryText);
    this.#hashes.push(hash);
  }

  /** Its newest entry, as a primary record names the one the next primary carries on from. */
  get logEnd(): { hash: string; sequence: number } | null {
    const hash = this.#hashes.at(-1);
    return hash === undefined ? null : { hash, sequence: this.#hashes.length };
  }

  /** Puts a new file at `path` and logs it. */
  addFile(path: string, file: FakeFile): void {
    this.files.set(path, file);
    this.log({ file: stateOf(file), kind: 'add-file', path });
  }

  connect(): SyncTransportClient {
    return {
      close: () => Promise.resolve(),
      openStream: ({ body }) =>
        Promise.resolve(this.#answerBytes(JSON.parse(body as string) as unknown)),
      peerFingerprint: this.peerFingerprint,
      requestJson: <TResponse>({ body, path }: { body?: unknown; path: string }) =>
        Promise.resolve().then(() => ({
          body: this.#answerJson(path, body) as TResponse,
          headers: {},
          status: 200,
        })),
      subscribeEvents: () => Promise.reject(new Error('The fake primary has no events.')),
    };
  }

  #answerJson(path: string, body: unknown): unknown {
    if (path === OPERATION_API_PATHS.primaryRecords) {
      return { records: this.records };
    }
    if (path === OPERATION_API_PATHS.entries) {
      return this.#listEntries(parse(LibraryEntriesRequestSchema, body).after ?? 0);
    }
    if (path === OPERATION_API_PATHS.gonePaths) {
      const { paths } = parse(GonePathsRequestSchema, body);
      return { gone: paths.filter((asked) => !this.#holds(asked)) };
    }
    const { afterSequence } = parse(OperationPageRequestSchema, body);
    const lastSequence = this.entryTexts.length;
    if (afterSequence < lastSequence && afterSequence + 1 < this.oldestSequence) {
      return { kind: 'trimmed', oldestSequence: this.oldestSequence };
    }
    // Two entries a page, so tests cover asking for the next one.
    const entries = this.entryTexts.slice(afterSequence, afterSequence + 2);
    return { entries, kind: 'entries', lastSequence };
  }

  #holds(path: string): boolean {
    const all = [...this.files.keys(), ...this.folders];
    return all.some((held) => held === path || held.startsWith(`${path}/`));
  }

  /** Two files or folders a page, numbered from 1, so tests cover asking for the next page. */
  #listEntries(after: number): LibraryEntriesResponse {
    if (this.listingPagesLeft === 0) {
      throw new Error('The connection was cut off.');
    }
    this.listingPagesLeft -= 1;
    const paths = [...this.folders, ...this.files.keys()];
    const entries = paths.slice(after, after + 2).map((path): LibraryEntry => {
      const file = this.files.get(path);
      if (!file) {
        return { kind: 'folder', path };
      }
      const { modifiedTimeMs, sizeBytes } = stateOf(file);
      return { kind: 'file', modifiedTimeMs, path, sizeBytes };
    });
    const sequence = this.loggedBeforeListing ?? this.entryTexts.length;
    const hash = this.#hashes[sequence - 1];
    return {
      entries,
      logEnd: hash === undefined ? null : { epoch: this.epoch, hash, sequence },
      next: after + 2 < paths.length ? after + 2 : null,
    };
  }

  #answerBytes(body: unknown): SyncStreamResponse {
    const { expectedModifiedTimeMs, expectedSizeBytes, path, ranges } = parse(
      FileBytesRequestSchema,
      body,
    );
    this.byteRequests.push({ path, ranges });
    const file = this.files.get(path);
    const bytes = Buffer.from(file?.content ?? '');
    const isExpected =
      file?.modifiedTimeMs === expectedModifiedTimeMs && bytes.length === expectedSizeBytes;
    const status = this.failingPaths.get(path) ?? (isExpected ? 200 : 412);
    const chunks = ranges.map(({ length, offset }) => bytes.subarray(offset, offset + length));
    return {
      body: Readable.from(sendChunks(chunks, this.cutOffAfterBytes)),
      close: () => null,
      headers: {},
      status,
    };
  }
}

function* sendChunks(chunks: Buffer[], cutOffAfterBytes: number | null): Generator<Buffer> {
  if (cutOffAfterBytes === null) {
    yield* chunks;
    return;
  }
  yield Buffer.concat(chunks).subarray(0, cutOffAfterBytes);
  throw new Error('The connection was cut off.');
}
