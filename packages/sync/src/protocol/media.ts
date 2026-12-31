import {
  HOST_API_PATHS,
  NonEmptyShortText,
  NonNegativeInt,
  PositiveInt,
} from '#protocol/primitives';
import { JOB_KINDS, type JobKind, PREVIEW_FORMATS, type PreviewFormat } from '@prism/shared';
import {
  array,
  boolean,
  type InferOutput,
  literal,
  maxLength,
  maxValue,
  minValue,
  nullable,
  object,
  optional,
  picklist,
  pipe,
  variant,
} from 'valibot';

/** Maximum thumbnail items a client may include in one screen-contents stream request. */
export const MAX_THUMBNAIL_STREAM_ITEMS = 2048;
/** Minimum, default, and maximum longest-edge size in pixels for screen-sized previews. */
export const MIN_PREVIEW_DIMENSION_PX = 256;
export const DEFAULT_PREVIEW_DIMENSION_PX = 2560;
export const MAX_PREVIEW_DIMENSION_PX = 4096;

/** The nearest size to `dimensionPx` that a host makes previews in. */
export function clampPreviewDimension(dimensionPx: number): number {
  return Math.min(MAX_PREVIEW_DIMENSION_PX, Math.max(MIN_PREVIEW_DIMENSION_PX, dimensionPx));
}

const JobCountsSchema = object({
  running: NonNegativeInt,
  waiting: NonNegativeInt,
});

const JobCountsByKindSchema = object(
  Object.fromEntries(JOB_KINDS.map((kind) => [kind, JobCountsSchema])) as Record<
    JobKind,
    typeof JobCountsSchema
  >,
);

const WalkProgressSchema = object({
  found: NonNegativeInt,
  fullRead: boolean(),
  looked: NonNegativeInt,
});

const FolderCheckSchema = object({
  complete: boolean(),
  endedMs: NonNegativeInt,
  found: NonNegativeInt,
  fullRead: boolean(),
  looked: NonNegativeInt,
});

const DetailsProgressSchema = object({
  photos: NonNegativeInt,
  read: NonNegativeInt,
  unreadable: NonNegativeInt,
});

const PackedThumbnailsProgressSchema = object({
  built: NonNegativeInt,
  total: NonNegativeInt,
});

export const HostActivitySchema = object({
  connectedClients: NonNegativeInt,
  details: nullable(DetailsProgressSchema),
  jobs: JobCountsByKindSchema,
  lastCheck: nullable(FolderCheckSchema),
  offline: boolean(),
  /** How far making every thumbnail has come; `null` while the host isn't doing that. */
  packedThumbnails: nullable(PackedThumbnailsProgressSchema),
  snapshotBuilding: boolean(),
  updatedMs: NonNegativeInt,
  waitingForLaunchCheck: boolean(),
  walk: nullable(WalkProgressSchema),
});
export type HostActivity = InferOutput<typeof HostActivitySchema>;

/** Server-to-client live events pushed over the `/api/v1/events` stream. */
export const HostEventSchema = variant('kind', [
  object({
    catalogEpoch: NonEmptyShortText,
    detailsOnly: boolean(),
    kind: literal('catalog-changed'),
    latestChangeNumber: NonNegativeInt,
    libraryId: NonEmptyShortText,
    timestampMs: NonNegativeInt,
  }),
  object({
    activity: HostActivitySchema,
    kind: literal('activity'),
  }),
  object({
    kind: literal('library-status'),
    libraryId: NonEmptyShortText,
    online: boolean(),
  }),
  object({
    kind: literal('heartbeat'),
    timestampMs: NonNegativeInt,
  }),
]);
export type HostEvent = InferOutput<typeof HostEventSchema>;

export const THUMBNAIL_STREAM_PRIORITIES = ['visible', 'nearby', 'folder-cover'] as const;
export type ThumbnailStreamPriority = (typeof THUMBNAIL_STREAM_PRIORITIES)[number];

export const ThumbnailStreamItemSchema = object({
  entry: PositiveInt,
  priority: picklist(THUMBNAIL_STREAM_PRIORITIES),
  thumbnailKey: NonEmptyShortText,
});
export type ThumbnailStreamItem = InferOutput<typeof ThumbnailStreamItemSchema>;

const ThumbnailStreamItemsSchema = pipe(
  array(ThumbnailStreamItemSchema),
  maxLength(MAX_THUMBNAIL_STREAM_ITEMS),
);

export const ThumbnailStreamRequestSchema = object({
  /** Ordered list of thumbnails to stream; earlier items are sent first. */
  items: ThumbnailStreamItemsSchema,
  /** Soft byte budget for thumbnails kept in flight (typically ~2 screens of tiles). */
  maxInFlightBytes: optional(PositiveInt),
});
export type ThumbnailStreamRequest = InferOutput<typeof ThumbnailStreamRequestSchema>;

/** Header preceding each binary payload on a streamed thumbnail response. */
export const ThumbnailFrameHeaderSchema = variant('kind', [
  object({
    byteLength: NonNegativeInt,
    contentType: NonEmptyShortText,
    entry: PositiveInt,
    kind: literal('thumbnail'),
    thumbnailKey: NonEmptyShortText,
  }),
  object({
    entry: PositiveInt,
    kind: literal('missing'),
    thumbnailKey: NonEmptyShortText,
  }),
]);
export type ThumbnailFrameHeader = InferOutput<typeof ThumbnailFrameHeaderSchema>;

const PreviewDimensionSchema = pipe(
  PositiveInt,
  minValue(MIN_PREVIEW_DIMENSION_PX),
  maxValue(MAX_PREVIEW_DIMENSION_PX),
);

export const PreviewRequestSchema = object({
  entry: PositiveInt,
  format: optional(picklist(PREVIEW_FORMATS)),
  /** Asks for the photo at its full size, for zooming in; `maxDimensionPx` is ignored then. */
  full: optional(boolean()),
  maxDimensionPx: PreviewDimensionSchema,
  thumbnailKey: optional(NonEmptyShortText),
  /** Asks for the photo without the edits made to it in Lightroom. */
  unedited: optional(boolean()),
});

/**
 * Returns the versioned Host API path for a preview of `entry`: screen-sized, or with `full` at its
 * full size, for a photo no browser shows from its own file, such as a RAW or edited one. With
 * `unedited` it leaves out the edits made in Lightroom.
 */
export function buildPreviewPath(
  entry: number,
  options: {
    format?: PreviewFormat;
    full?: boolean;
    maxDimensionPx?: number;
    thumbnailKey?: string;
    unedited?: boolean;
  } = {},
): string {
  const params = new URLSearchParams();
  if (options.full) {
    params.set('full', '1');
  }
  if (options.maxDimensionPx !== undefined) {
    params.set('maxDimensionPx', String(options.maxDimensionPx));
  }
  if (options.format !== undefined) {
    params.set('format', options.format);
  }
  if (options.thumbnailKey !== undefined) {
    params.set('thumbnailKey', options.thumbnailKey);
  }
  if (options.unedited) {
    params.set('unedited', '1');
  }
  const query = params.toString();
  return query.length > 0
    ? `${HOST_API_PATHS.previewPrefix}${entry}?${query}`
    : `${HOST_API_PATHS.previewPrefix}${entry}`;
}

/** Returns the versioned Host API path for streaming an original file by `entry`. */
export function buildOriginalPath(entry: number): string {
  return `${HOST_API_PATHS.originalPrefix}${entry}`;
}
