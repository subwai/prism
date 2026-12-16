import { NonNegativeInt, PathText, PositiveInt } from '#protocol/primitives';
import {
  array,
  boolean,
  type InferOutput,
  maxLength,
  nonEmpty,
  nullable,
  number,
  object,
  optional,
  pipe,
  regex,
  string,
} from 'valibot';

// A hand-over gives a host's catalog what a Mac's catalog of the same library already read over
// the share, once, so the host doesn't read every photo again: each photo's details, and the
// thumbnail the Mac kept of it. The Mac sends them in pages, oldest entry first. The host keeps
// each page as it comes and adopts a photo's details when its own read of the folders lists the
// same file: the same path, the same size and a modified time within the tolerance.

/** The most files one hand-over page holds. A page with every thumbnail is about 4 MB. */
export const MAX_HAND_OVER_PAGE = 250;
/** The largest a hand-over page's request may be, for thumbnails larger than most. */
export const MAX_HAND_OVER_PAGE_BYTES = 32 * 1024 * 1024;
/** The longest a photo's details may be, as JSON text. Most are a few hundred bytes. */
const MAX_DETAILS_TEXT = 64 * 1024;
/** A thumbnail's longest, base64-encoded: 72 KB of WebP. Thumbnails average 12 KB. */
export const MAX_THUMBNAIL_BASE64 = 96 * 1024;
/** Where a sender is in its catalog, which only it reads; see `HandOverPage.resumeFrom`. */
const MAX_CURSOR_TEXT = 256;

/** A thumbnail key: the 64 hex digits `listedThumbnailKey` makes. */
const ThumbnailKeySchema = pipe(string(), regex(/^[0-9a-f]{64}$/u));
const DetailsTextSchema = pipe(string(), nonEmpty(), maxLength(MAX_DETAILS_TEXT));
const ThumbnailBytesSchema = pipe(string(), nonEmpty(), maxLength(MAX_THUMBNAIL_BASE64));
const HandOverIdSchema = pipe(string(), nonEmpty(), maxLength(MAX_CURSOR_TEXT));
const CursorSchema = pipe(string(), maxLength(MAX_CURSOR_TEXT));

/** A thumbnail a sender kept, which travels with its file's details. */
const HandedOverThumbnailSchema = object({
  /** The WebP bytes, base64-encoded. */
  bytes: ThumbnailBytesSchema,
  /** The key the sender kept it under, which the receiver keeps it under until it adopts it. */
  key: ThumbnailKeySchema,
});

/** One photo or video handed over: its file as the sender listed it, and what it read of it. */
export const HandedOverFileSchema = object({
  /** Its details, as the JSON text of the page's details format. */
  details: DetailsTextSchema,
  modifiedTimeMs: number(),
  /** The file's path inside the library, with `/` between names, as entry IDs are. */
  path: PathText,
  sizeBytes: NonNegativeInt,
  /** The thumbnail the sender kept of it, if it had one. */
  thumbnail: optional(HandedOverThumbnailSchema),
});
export type HandedOverFile = InferOutput<typeof HandedOverFileSchema>;

/** A page of a hand-over, which a host keeps before it answers. */
export const HandOverPageSchema = object({
  /** The format of every file's details; see `DETAILS_FORMAT_VERSION`. */
  detailsFormat: PositiveInt,
  files: pipe(array(HandedOverFileSchema), maxLength(MAX_HAND_OVER_PAGE)),
  /**
   * Names this hand-over, such as the sender's library and catalog epoch. A page of another
   * hand-over than the one under way starts it over.
   */
  handOverId: HandOverIdSchema,
  /** Whether this is the hand-over's last page. */
  isLast: boolean(),
  /** Where the sender carries on from after this page, which the host keeps for a resume. */
  resumeFrom: CursorSchema,
});
export type HandOverPage = InferOutput<typeof HandOverPageSchema>;

/** What a host says of hand-overs: what it can adopt, and how far the one under way got. */
export const HandOverStateSchema = object({
  /** The hand-over the host last kept a page of, or `null` if none. */
  handOverId: nullable(HandOverIdSchema),
  /** Whether its last page came. */
  isFinished: boolean(),
  /** The details formats the host adopts; a sender with none of them hands nothing over. */
  readableDetailsFormats: pipe(array(PositiveInt), maxLength(64)),
  /** Where its sender carries on from, as its last kept page said. */
  resumeFrom: nullable(CursorSchema),
});
export type HandOverState = InferOutput<typeof HandOverStateSchema>;
