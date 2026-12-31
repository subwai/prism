import { wantedAdjustments } from '#library/wanted-adjustments';
import type { NumberedCatalogEntry } from '@prism/catalog';
import type { PhotoLibrary } from '@prism/library';
import {
  type ConvertedPhoto,
  convertPhoto,
  type DecodeSlot,
  entryThumbnailKey,
  generatePreview,
  mediaKind,
} from '@prism/media';
import { isPreviewFormat, parsePositiveInteger, type PreviewFormat } from '@prism/shared';
import { clampPreviewDimension, DEFAULT_PREVIEW_DIMENSION_PX } from '@prism/sync';
import { LRUCache } from 'lru-cache';

/** Soft memory cap for the bounded in-memory preview LRU cache (32 MiB). */
const DEFAULT_MAX_PREVIEW_CACHE_BYTES = 32 * 1024 * 1024;
/** Upper bound on cached preview entries regardless of byte size. */
const DEFAULT_MAX_PREVIEW_CACHE_ITEMS = 128;
/**
 * Memory cap for full-size previews (64 MiB), a few photos to go back and forth between. They are
 * kept apart, as a single one would push out dozens of screen-sized previews.
 */
const MAX_FULL_SIZE_CACHE_BYTES = 64 * 1024 * 1024;

/** Parsed and clamped query parameters for a preview request. */
export interface ParsedPreviewParams {
  /** Whether the photo is wanted at its full size, for zooming in, in whatever format suits it. */
  isFullSize: boolean;
  /** Whether the photo is wanted without the edits made to it in Lightroom. */
  isUnedited: boolean;
  format: PreviewFormat;
  maxDimensionPx: number;
}

/** Cached preview payload with its deterministic ETag. */
export interface CachedPreview extends ConvertedPhoto {
  etag: string;
}

/** Parses `full` and `unedited`, and parses and clamps `maxDimensionPx` (or `maxDimension`) and `format`. */
export function parsePreviewQueryParams(
  query: URLSearchParams,
): { kind: 'ok'; params: ParsedPreviewParams } | { kind: 'invalid'; message: string } {
  const rawFormat = query.get('format');
  let format: PreviewFormat = 'webp';
  if (rawFormat !== null && rawFormat.length > 0) {
    if (!isPreviewFormat(rawFormat)) {
      return {
        kind: 'invalid',
        message: `Unsupported preview format "${rawFormat}"; expected webp or jpeg.`,
      };
    }
    format = rawFormat;
  }

  const rawDimension = query.get('maxDimensionPx') ?? query.get('maxDimension');
  let maxDimensionPx = DEFAULT_PREVIEW_DIMENSION_PX;
  if (rawDimension !== null && rawDimension.length > 0) {
    const dimensionPx = parsePositiveInteger(rawDimension);
    if (dimensionPx === null) {
      return {
        kind: 'invalid',
        message: `Invalid maxDimensionPx "${rawDimension}"; expected a positive integer.`,
      };
    }
    maxDimensionPx = clampPreviewDimension(dimensionPx);
  }

  const isFullSize = query.get('full') === '1';
  const isUnedited = query.get('unedited') === '1';
  return { kind: 'ok', params: { format, isFullSize, isUnedited, maxDimensionPx } };
}

/** Names the edits a preview shows, or `null` when it shows none. */
function shownAdjustmentsHash(
  entry: NumberedCatalogEntry,
  { isUnedited }: ParsedPreviewParams,
): string | null {
  return isUnedited ? null : (entry.adjustmentsHash ?? null);
}

/**
 * Builds a stable cache key for an entry, with the edits shown, and preview parameters. An edited
 * photo asked for without its edits has a key of its own, so neither replaces the other.
 */
export function previewCacheKeyFor(
  entry: NumberedCatalogEntry,
  params: ParsedPreviewParams,
): string {
  const adjustmentsHash = shownAdjustmentsHash(entry, params);
  const base =
    entryThumbnailKey({ ...entry, adjustmentsHash }) ??
    `${entry.entry}:${entry.size ?? 0}:${entry.modifiedMs ?? 0}:${adjustmentsHash ?? ''}`;
  return params.isFullSize ? `${base}:full` : `${base}:${params.maxDimensionPx}:${params.format}`;
}

/**
 * Generates and caches photo previews through `PhotoLibrary.scheduler`, bounded to a fixed byte cap
 * so host memory stays constant regardless of library size.
 */
export class HostPreviewCache {
  readonly #screenSized: LRUCache<string, CachedPreview>;
  readonly #fullSize = new LRUCache<string, CachedPreview>({
    maxSize: MAX_FULL_SIZE_CACHE_BYTES,
    sizeCalculation: (value) => Math.max(1, value.data.byteLength),
  });

  constructor(options: { maxBytes?: number; maxItems?: number } = {}) {
    this.#screenSized = new LRUCache<string, CachedPreview>({
      max: options.maxItems ?? DEFAULT_MAX_PREVIEW_CACHE_ITEMS,
      maxSize: options.maxBytes ?? DEFAULT_MAX_PREVIEW_CACHE_BYTES,
      sizeCalculation: (value) => Math.max(1, value.data.byteLength),
    });
  }

  /** Returns a cached preview if present, without touching disk. */
  get(cacheKey: string): CachedPreview | undefined {
    return this.#screenSized.get(cacheKey) ?? this.#fullSize.get(cacheKey);
  }

  /**
   * Generates a preview for `entry` through `library.scheduler` (sharing work across
   * concurrent requests for the same key) and stores it in the bounded LRU cache.
   */
  async getOrGenerate(options: {
    entry: NumberedCatalogEntry;
    library: PhotoLibrary;
    params: ParsedPreviewParams;
    signal: AbortSignal;
  }): Promise<CachedPreview> {
    const { entry, library, params, signal } = options;
    if (mediaKind(entry.id) !== 'image') {
      throw new Error('Previews are only supported for photo entries.');
    }

    const cacheKey = previewCacheKeyFor(entry, params);
    const cached = this.get(cacheKey);
    if (cached) {
      return cached;
    }

    const filePath = await library.resolve(entry.id);
    const adjustments = await wantedAdjustments(
      library,
      entry.id,
      shownAdjustmentsHash(entry, params),
    );
    const onAbort = (): void => {
      library.scheduler.reschedule();
    };
    signal.addEventListener('abort', onAbort, { once: true });

    let generated: ConvertedPhoto;
    try {
      generated = await library.scheduler.run(
        'conversion',
        `preview:${cacheKey}`,
        () => (signal.aborted ? null : 'visible'),
        (jobSignal) => {
          const combinedSignal = AbortSignal.any([jobSignal, signal]);
          const decodeSlot: DecodeSlot = (decode) =>
            library.scheduler.run(
              'decode',
              `preview-decode:${cacheKey}`,
              () => (combinedSignal.aborted ? null : 'visible'),
              decode,
            );
          const howToRead = { adjustments, decodeSlot, signal: combinedSignal };
          return params.isFullSize
            ? convertPhoto(filePath, howToRead)
            : generatePreview(filePath, {
                ...howToRead,
                format: params.format,
                maxEdge: params.maxDimensionPx,
              });
        },
      );
    } finally {
      signal.removeEventListener('abort', onAbort);
    }

    const record: CachedPreview = {
      data: generated.data,
      etag: `"${cacheKey}"`,
      type: generated.type,
    };
    (params.isFullSize ? this.#fullSize : this.#screenSized).set(cacheKey, record);
    return record;
  }

  /** Clears all cached previews (for example when switching library roots). */
  clear(): void {
    this.#screenSized.clear();
    this.#fullSize.clear();
  }
}
