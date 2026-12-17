import { BLOCK_CONTENT_HASH_ALGORITHM } from '#blocks/block-hash-table';
import { NamedHashSchema } from '#notes/note-schema';
import {
  HOST_API_PATHS,
  NonEmptyShortText,
  NonNegativeInt,
  PathText,
  PositiveInt,
} from '#protocol/primitives';
import { type InferOutput, is, literal, object, strictObject, variant } from 'valibot';

// A device uploads a file it added as the body of one or more requests to the file's own upload
// path, named by its content hash and size. The hash and size name the upload, rather than the
// device or the add, so an upload cut off midway picks up where it stopped, and two devices
// adding the same file send its bytes into the same upload instead of two. Each request says, in
// `x-prism-upload-offset`, where its bytes start; the host answers with what it now holds.

/**
 * The hash algorithm uploads and the operation log share (`sha256-4mib-blocks:<hex>`), so an
 * upload hashed while arriving enters the primary's cache without reading the file back off disk.
 */
export { BLOCK_CONTENT_HASH_ALGORITHM as CONTENT_HASH_ALGORITHM } from '#blocks/block-hash-table';

/** A content hash this build can check: `sha256-4mib-blocks:` and 64 lowercase hex digits. */
const CHECKABLE_HASH_PATTERN = new RegExp(`^${BLOCK_CONTENT_HASH_ALGORITHM}:[0-9a-f]{64}$`, 'u');

/** A file's content hash and size, which together name its upload. */
export interface UploadName {
  /** A hash of the whole file that names its algorithm, as `sha256-4mib-blocks:<hex>`. */
  contentHash: string;
  sizeBytes: number;
}

/** Whether this build can check `contentHash`, as opposed to one made by another algorithm. */
export function isCheckableContentHash(contentHash: string): boolean {
  return CHECKABLE_HASH_PATTERN.test(contentHash);
}

/** The path a device sends the file named `upload` to, and asks how much of it the host has. */
export function buildUploadPath(upload: UploadName): string {
  return `${HOST_API_PATHS.uploadPrefix}${upload.contentHash}/${upload.sizeBytes}`;
}

/** How a request's path names an upload; see each kind. */
export type UploadPathResult =
  | { kind: 'upload'; upload: UploadName }
  /** Not an upload path at all. */
  | { kind: 'not-an-upload' }
  /** An upload path whose hash or size can't be read. */
  | { kind: 'invalid'; reason: string };

/** Reads the upload a request's path names; see `buildUploadPath`. */
export function parseUploadPath(pathname: string): UploadPathResult {
  if (!pathname.startsWith(HOST_API_PATHS.uploadPrefix)) {
    return { kind: 'not-an-upload' };
  }
  const [contentHash, sizeText, ...rest] = pathname
    .slice(HOST_API_PATHS.uploadPrefix.length)
    .split('/');
  if (contentHash === undefined || sizeText === undefined || rest.length > 0) {
    return { kind: 'invalid', reason: 'An upload path is /api/v1/uploads/<hash>/<size>.' };
  }
  if (!is(NamedHashSchema, contentHash)) {
    return { kind: 'invalid', reason: 'The upload’s hash must look like "<algorithm>:<hex>".' };
  }
  if (!/^(?:0|[1-9]\d*)$/u.test(sizeText) || !Number.isSafeInteger(Number(sizeText))) {
    return { kind: 'invalid', reason: 'The upload’s size must be a whole number of bytes.' };
  }
  return { kind: 'upload', upload: { contentHash, sizeBytes: Number(sizeText) } };
}

/**
 * How much of an upload the host holds, as it answers both a look at the upload and a request
 * that sent bytes. See each kind.
 */
export const UploadStateSchema = variant('kind', [
  object({
    /** The host holds the first `receivedBytes` of the file, and waits for the rest. */
    kind: literal('receiving'),
    receivedBytes: NonNegativeInt,
  }),
  object({
    /** The host holds the whole file, and its hash matched. It waits to be filed. */
    kind: literal('verified'),
  }),
  object({
    /**
     * The bytes didn't start where the host's copy ends, so it kept none of them. Send again from
     * `receivedBytes`, as another device may be sending the same file.
     */
    kind: literal('wrong-offset'),
    receivedBytes: NonNegativeInt,
  }),
  object({
    /** The whole file arrived but its hash didn't match the one it was sent under; none was kept. */
    kind: literal('wrong-hash'),
  }),
]);
export type UploadState = InferOutput<typeof UploadStateSchema>;

/** Where a catalog holds a change: its epoch and change number, as an outbox's confirmations name. */
export const CatalogChangePointSchema = strictObject({
  changeNumber: NonNegativeInt,
  epoch: NonEmptyShortText,
});

/**
 * What the primary tells a device once a file it added is safely in the library. The device may
 * drop its own copy once its copy of the catalog holds `change`. See each kind.
 */
export const FiledAddSchema = variant('kind', [
  strictObject({
    change: CatalogChangePointSchema,
    /** The host catalog's number for the new entry. */
    entry: PositiveInt,
    /** The file was moved into place: at `path`, under a free name if its own was taken. */
    kind: literal('filed'),
    /** Its library-relative path, with `/` between names. */
    path: PathText,
  }),
  strictObject({
    change: CatalogChangePointSchema,
    entry: PositiveInt,
    /**
     * The library already held the same file, at `path`, so it wasn't filed again and the upload
     * was dropped.
     */
    kind: literal('already-there'),
    path: PathText,
  }),
]);
export type FiledAdd = InferOutput<typeof FiledAddSchema>;
