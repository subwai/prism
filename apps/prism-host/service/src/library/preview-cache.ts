import { entryThumbnailKey } from '#library/thumbnails/entry-thumbnail-key';
import type { HostCatalogEntryRecord } from '#repositories/catalog-entries';
import type { PhotoLibrary } from '@prism/library';
import { generatePreview, mediaKind, type PreviewFormat, type ScreenPreview } from '@prism/media';
import {
  DEFAULT_PREVIEW_DIMENSION_PX,
  MAX_PREVIEW_DIMENSION_PX,
  MIN_PREVIEW_DIMENSION_PX,
  PREVIEW_FORMATS,
} from '@prism/sync';
import { LRUCache } from 'lru-cache';

/** Soft memory cap for the bounded in-memory preview LRU cache (32 MiB). */
const DEFAULT_MAX_PREVIEW_CACHE_BYTES = 32 * 1024 * 1024;
/** Upper bound on cached preview entries regardless of byte size. */
const DEFAULT_MAX_PREVIEW_CACHE_ITEMS = 128;
const POSITIVE_INT_PATTERN = /^[1-9]\d*$/u;

/** Parsed and clamped query parameters for a screen-sized preview request. */
export interface ParsedPreviewParams {
  format: PreviewFormat;
  maxDimensionPx: number;
}

/** Cached screen-sized preview payload with its deterministic ETag. */
export interface CachedScreenPreview {
  data: Uint8Array;
  etag: string;
  height: number;
  type: 'image/webp' | 'image/jpeg';
  width: number;
}

/** Parses and clamps `maxDimensionPx` (or `maxDimension`) and `format` query parameters. */
export function parsePreviewQueryParams(
  query: URLSearchParams,
): { kind: 'ok'; params: ParsedPreviewParams } | { kind: 'invalid'; message: string } {
  const rawFormat = query.get('format');
  let format: PreviewFormat = 'webp';
  if (rawFormat !== null && rawFormat.length > 0) {
    if (!(PREVIEW_FORMATS as readonly string[]).includes(rawFormat)) {
      return {
        kind: 'invalid',
        message: `Unsupported preview format "${rawFormat}"; expected webp or jpeg.`,
      };
    }
    format = rawFormat as PreviewFormat;
  }

  const rawDimension = query.get('maxDimensionPx') ?? query.get('maxDimension');
  let maxDimensionPx = DEFAULT_PREVIEW_DIMENSION_PX;
  if (rawDimension !== null && rawDimension.length > 0) {
    if (!POSITIVE_INT_PATTERN.test(rawDimension)) {
      return {
        kind: 'invalid',
        message: `Invalid maxDimensionPx "${rawDimension}"; expected a positive integer.`,
      };
    }
    const parsed = Number(rawDimension);
    if (!Number.isSafeInteger(parsed)) {
      return {
        kind: 'invalid',
        message: `Invalid maxDimensionPx "${rawDimension}"; expected a safe integer.`,
      };
    }
    maxDimensionPx = Math.min(MAX_PREVIEW_DIMENSION_PX, Math.max(MIN_PREVIEW_DIMENSION_PX, parsed));
  }

  return { kind: 'ok', params: { format, maxDimensionPx } };
}

/**
 * Generates and caches screen-sized photo previews through `PhotoLibrary.scheduler`, bounded to a
 * fixed byte cap so host memory stays constant regardless of library size.
 */
/** Builds a stable cache key for an entry + preview parameters. */
export function previewCacheKeyFor(
  entry: HostCatalogEntryRecord,
  params: ParsedPreviewParams,
): string {
  const base =
    entryThumbnailKey(entry) ?? `${entry.entry}:${entry.size ?? 0}:${entry.modifiedMs ?? 0}`;
  return `${base}:${params.maxDimensionPx}:${params.format}`;
}

export class HostPreviewCache {
  readonly #cache: LRUCache<string, CachedScreenPreview>;

  constructor(options: { maxBytes?: number; maxItems?: number } = {}) {
    this.#cache = new LRUCache<string, CachedScreenPreview>({
      max: options.maxItems ?? DEFAULT_MAX_PREVIEW_CACHE_ITEMS,
      maxSize: options.maxBytes ?? DEFAULT_MAX_PREVIEW_CACHE_BYTES,
      sizeCalculation: (value) => Math.max(1, value.data.byteLength),
    });
  }

  /** Returns a cached preview if present, without touching disk. */
  get(cacheKey: string): CachedScreenPreview | undefined {
    return this.#cache.get(cacheKey);
  }

  /**
   * Generates a screen-sized preview for `entry` through `library.scheduler` (sharing work across
   * concurrent requests for the same key) and stores it in the bounded LRU cache.
   */
  async getOrGenerate(options: {
    entry: HostCatalogEntryRecord;
    library: PhotoLibrary;
    params: ParsedPreviewParams;
    signal: AbortSignal;
  }): Promise<CachedScreenPreview> {
    const { entry, library, params, signal } = options;
    if (mediaKind(entry.id) !== 'image') {
      throw new Error('Screen-sized previews are only supported for photo entries.');
    }

    const cacheKey = previewCacheKeyFor(entry, params);
    const cached = this.#cache.get(cacheKey);
    if (cached) {
      return cached;
    }

    const filePath = await library.resolve(entry.id);
    const onAbort = (): void => {
      library.scheduler.reschedule();
    };
    signal.addEventListener('abort', onAbort, { once: true });

    let generated: ScreenPreview;
    try {
      generated = await library.scheduler.run(
        'conversion',
        `preview:${cacheKey}`,
        () => (signal.aborted ? null : 'visible'),
        (jobSignal) => {
          const combinedSignal = AbortSignal.any([jobSignal, signal]);
          return generatePreview(filePath, {
            decodeSlot: (decode) =>
              library.scheduler.run(
                'decode',
                `preview-decode:${cacheKey}`,
                () => (combinedSignal.aborted ? null : 'visible'),
                decode,
              ),
            format: params.format,
            maxEdge: params.maxDimensionPx,
            signal: combinedSignal,
          });
        },
      );
    } finally {
      signal.removeEventListener('abort', onAbort);
    }

    const record: CachedScreenPreview = {
      data: generated.data,
      etag: `"${cacheKey}"`,
      height: generated.height,
      type: generated.type,
      width: generated.width,
    };
    this.#cache.set(cacheKey, record);
    return record;
  }

  /** Clears all cached previews (for example when switching library roots). */
  clear(): void {
    this.#cache.clear();
  }
}
