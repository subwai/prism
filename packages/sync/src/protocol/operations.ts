import { MAX_OPERATION_TEXT_LENGTH } from '#operations/operation-text';
import { SignedPrimaryRecordSchema } from '#primary/signed-primary-record';
import { NonNegativeInt, PositiveInt } from '#protocol/primitives';
import {
  array,
  type InferOutput,
  literal,
  maxLength,
  maxValue,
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
// An owner makes a host the library's first primary by sending `libraryPrimary` the first
// primary record, signed on the owner's device.

/** The operation-log paths of the host API. */
export const OPERATION_API_PATHS = {
  operations: '/api/v1/operations',
  primaryRecords: '/api/v1/operations/primary-records',
} as const;

/** The most entries one page holds. */
export const MAX_OPERATIONS_PER_PAGE = 1000;

/**
 * The most entry text one page holds, in characters, past its first entry: 4 MB keeps a page
 * quick to send away from home. Entries are a few hundred bytes, so a page is usually full by
 * count; one with large patches is cut short by size.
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

/** Makes the host the library's first primary, with the record an owner's device signed. */
export const MakePrimaryRequestSchema = strictObject({
  record: SignedPrimaryRecordSchema,
});
export type MakePrimaryRequest = InferOutput<typeof MakePrimaryRequestSchema>;
