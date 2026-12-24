import { ByteSliceSchema, MAX_CHANGED_RANGES } from '#operations/changed-ranges';
import { OperationHashSchema } from '#operations/operation-schema';
import { MAX_OPERATION_TEXT_LENGTH } from '#operations/operation-text';
import { LibraryPathSchema } from '#paths/path-schemas';
import { SignedPrimaryRecordSchema } from '#primary/signed-primary-record';
import { NonNegativeInt, PositiveInt } from '#protocol/primitives';
import {
  array,
  finite,
  type InferOutput,
  literal,
  maxLength,
  maxValue,
  minLength,
  nullable,
  number,
  optional,
  pipe,
  strictObject,
  string,
  variant,
} from 'valibot';

// How a mirror pulls the primary's operation log:
//
// 1. It reads the library's signed primary records from `primaryRecords`, which say which host
//    is the primary and which epoch its entries are in.
// 2. It asks `operations` for the entries after the last one it applied, page by page. Asking
//    for the entries after a sequence also tells the primary the mirror has applied those up to
//    it, so the log may trim them once every mirror has.
// 3. If the primary trimmed entries the mirror still lacks, the answer says so, and the mirror
//    catches up from the primary's catalog instead.
//
// A mirror that has nothing yet, or has fallen too far behind the log, first asks `entries` for
// all the primary's catalog lists, page by page, and then follows the log from where the first
// page says it was.
//
// An owner makes a host the library's first primary by sending `libraryPrimary` the first
// primary record, signed on the owner's device. Sending a mirror the next record there makes it the
// primary when the old one is gone. The mirror then sends its records to the old primary's
// `primaryRecords`, so that one stops when it is back.

/** The operation-log paths of the host API. */
export const OPERATION_API_PATHS = {
  entries: '/api/v1/operations/entries',
  fileBytes: '/api/v1/operations/bytes',
  gonePaths: '/api/v1/operations/gone-paths',
  operations: '/api/v1/operations',
  primaryRecords: '/api/v1/operations/primary-records',
} as const;

/** The most entries one page holds. */
export const MAX_OPERATIONS_PER_PAGE = 1000;

/**
 * The most entry text one page holds, in characters, past its first entry: 4 MB keeps a page
 * quick to send away from home. Entries are a few hundred bytes, so a page is usually full by
 * count; one with many changed ranges is cut short by size.
 */
export const MAX_OPERATION_PAGE_TEXT = 4 * 1024 * 1024;

/** How many entries a page may be asked to hold. */
const PageSizeSchema = pipe(PositiveInt, maxValue(MAX_OPERATIONS_PER_PAGE));

/** Asks for the entries after `afterSequence`, and says the mirror has applied those up to it. */
export const OperationPageRequestSchema = strictObject({
  afterSequence: NonNegativeInt,
  /** At most this many; `MAX_OPERATIONS_PER_PAGE` if left out. */
  maxEntries: optional(PageSizeSchema),
});
export type OperationPageRequest = InferOutput<typeof OperationPageRequestSchema>;

/** One entry's exact text; see `operations/`. The mirror reads each with `readOperation`. */
const EntryTextSchema = pipe(string(), maxLength(MAX_OPERATION_TEXT_LENGTH));

/** A page's entry texts, in order. */
const EntryTextsSchema = pipe(array(EntryTextSchema), maxLength(MAX_OPERATIONS_PER_PAGE));

export const OperationPageResponseSchema = variant('kind', [
  strictObject({
    /** The entries after the one asked for, in order with no gaps; none when it has them all. */
    entries: EntryTextsSchema,
    kind: literal('entries'),
    /** The newest entry's sequence, 0 while the log has none, so the mirror knows what remains. */
    lastSequence: NonNegativeInt,
  }),
  strictObject({
    /**
     * The log no longer holds the entry after the one asked for: it was trimmed, by age or size,
     * before this mirror had it. The mirror catches up from the primary's catalog.
     */
    kind: literal('trimmed'),
    /** The oldest entry the log still holds, or the next one it will write if it holds none. */
    oldestSequence: PositiveInt,
  }),
]);
export type OperationPageResponse = InferOutput<typeof OperationPageResponseSchema>;

/** The most primary records an answer holds: one per switch of the primary, ever. */
export const MAX_PRIMARY_RECORDS = 4096;

export const PrimaryRecordsResponseSchema = strictObject({
  /** Every record the host knows, by number, oldest first. */
  records: pipe(array(SignedPrimaryRecordSchema), maxLength(MAX_PRIMARY_RECORDS)),
});
export type PrimaryRecordsResponse = InferOutput<typeof PrimaryRecordsResponseSchema>;

const ModifiedTimeSchema = pipe(number(), finite());

/** The most files and folders one page of the library's entries lists. */
export const MAX_LIBRARY_ENTRIES_PER_PAGE = 4096;

/** Asks for the library's files and folders, in no order that means anything. */
export const LibraryEntriesRequestSchema = strictObject({
  /** `next` of the page before, or `null` for the first page. */
  after: nullable(PositiveInt),
});
export type LibraryEntriesRequest = InferOutput<typeof LibraryEntriesRequestSchema>;

const LibraryEntrySchema = variant('kind', [
  strictObject({
    kind: literal('file'),
    modifiedTimeMs: ModifiedTimeSchema,
    path: LibraryPathSchema,
    sizeBytes: NonNegativeInt,
  }),
  strictObject({ kind: literal('folder'), path: LibraryPathSchema }),
]);
export type LibraryEntry = InferOutput<typeof LibraryEntrySchema>;

/** The entry a mirror has got to in the log, and follows it from. */
const AppliedLogPointSchema = strictObject({
  epoch: PositiveInt,
  /** The entry's hash, from `hashOperation`. */
  hash: OperationHashSchema,
  sequence: PositiveInt,
});
export type AppliedLogPoint = InferOutput<typeof AppliedLogPointSchema>;

export const LibraryEntriesResponseSchema = strictObject({
  entries: pipe(array(LibraryEntrySchema), maxLength(MAX_LIBRARY_ENTRIES_PER_PAGE)),
  /**
   * The log's newest entry when the page was read, or `null` while the log has none. A change made
   * while the pages are read is logged after the first page's, so a mirror that follows the log
   * from there misses nothing.
   */
  logEnd: nullable(AppliedLogPointSchema),
  /** What to ask for the next page with, or `null` on the last. */
  next: nullable(PositiveInt),
});
export type LibraryEntriesResponse = InferOutput<typeof LibraryEntriesResponseSchema>;

/** The most paths a mirror asks about at once: at their longest, they fit in one request. */
export const MAX_PATHS_PER_GONE_CHECK = 1000;

const LibraryPathsSchema = pipe(array(LibraryPathSchema), maxLength(MAX_PATHS_PER_GONE_CHECK));

/** Asks which of these files and folders, which a mirror holds, the primary's library no longer has. */
export const GonePathsRequestSchema = strictObject({ paths: LibraryPathsSchema });

export const GonePathsResponseSchema = strictObject({
  /** Those of the paths asked about that are gone. */
  gone: LibraryPathsSchema,
});

/** A primary record an owner's device signed, which makes a host the primary or has it stop. */
export const PrimaryRecordRequestSchema = strictObject({
  record: SignedPrimaryRecordSchema,
});
export type PrimaryRecordRequest = InferOutput<typeof PrimaryRecordRequestSchema>;

/**
 * Asks the primary to stream one or more byte slices of a library file in order, with nothing
 * between them. For a small change, pass its ranges; for a whole or resumed file, pass one slice.
 */
export const FileBytesRequestSchema = strictObject({
  /** Expected file modified time; host answers 412 if the file moved past the 2 ms tolerance. */
  expectedModifiedTimeMs: optional(ModifiedTimeSchema),
  /** Expected file size; host answers 412 if it changed. */
  expectedSizeBytes: optional(NonNegativeInt),
  /** Library path (with `/`, may be inside Prism's Trash). */
  path: LibraryPathSchema,
  /** Slices to stream in order; at least one, at most `MAX_CHANGED_RANGES`. */
  ranges: pipe(array(ByteSliceSchema), minLength(1), maxLength(MAX_CHANGED_RANGES)),
});
export type FileBytesRequest = InferOutput<typeof FileBytesRequestSchema>;
