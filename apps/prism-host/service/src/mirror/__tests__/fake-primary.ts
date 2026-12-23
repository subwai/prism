import { signFirstPrimaryRecord } from '#operations/__tests__/test-operations';
import {
  BlockHasher,
  encodeOperation,
  FileBytesRequestSchema,
  type FileState,
  generateDeviceIdentity,
  type HashedFileState,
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

const owner = { deviceId: 'owner-mac', identity: generateDeviceIdentity({ commonName: 'owner' }) };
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
  /** Each request for a file's bytes, as its path and the ranges asked for. */
  readonly byteRequests: { path: string; ranges: { length: number; offset: number }[] }[] = [];
  /** The log's entry texts, in order. */
  readonly entryTexts: string[] = [];
  /** The status to answer a request for a path's bytes with, in place of the bytes. */
  readonly failingPaths = new Map<string, number>();
  /** The oldest entry it says it still has. */
  oldestSequence = 1;
  /** How many bytes to send of a file before cutting off, or `null` to send them all. */
  cutOffAfterBytes: number | null = null;
  peerFingerprint = PRIMARY_KEY;
  records = [signFirstPrimaryRecord({ hostKey: PRIMARY_KEY, libraryId: LIBRARY_ID, owner })];
  #lastHash: string | null = null;

  /** Logs `change`, made a second after the one before unless `entry` says otherwise. */
  log(
    change: OperationChange,
    entry: Partial<Pick<OperationEntry, 'epoch' | 'recordedAtMs' | 'source'>> = {},
  ): void {
    const sequence = this.entryTexts.length + 1;
    const { entryText, hash } = encodeOperation({
      change,
      epoch: 1,
      formatVersion: OPERATION_FORMAT_VERSION,
      previousHash: this.#lastHash,
      primaryNumber: 1,
      recordedAtMs: sequence * 1000,
      sequence,
      source: 'prism',
      ...entry,
    });
    this.entryTexts.push(entryText);
    this.#lastHash = hash;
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
        Promise.resolve({
          body: this.#answerJson(path, body) as TResponse,
          headers: {},
          status: 200,
        }),
      subscribeEvents: () => Promise.reject(new Error('The fake primary has no events.')),
    };
  }

  #answerJson(path: string, body: unknown): unknown {
    if (path === OPERATION_API_PATHS.primaryRecords) {
      return { records: this.records };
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
