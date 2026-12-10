import { openHostMediaStream } from '#hosts';
import { fileResponse } from '#photos/main/media-protocol/file-response';
import {
  hostMediaResponse,
  type HostMediaStreamOpener,
} from '#photos/main/media-protocol/host-media-response';
import { listedKeyOf, listedThumbnailFile } from '#photos/main/media-protocol/listed-thumbnail';
import { type FolderSession, type Session, sessionWithId } from '#photos/main/sessions';
import { mainThumbnailCache } from '#photos/main/thumbnail-directory';
import { rendererOrigin } from '#renderer-url';
import { markUsed, type ThumbnailCache, thumbnailFile } from '@prism/media';
import { needsConversion } from '@prism/shared';
import type { PreviewFormat } from '@prism/sync';
import { protocol } from 'electron';
import { LRUCache } from 'lru-cache';

const METHOD_NOT_ALLOWED = 405;
const NOT_FOUND = 404;
const THUMBNAIL_KEY_PATTERN = /^[a-f\d]{64}$/u;

/** The URL that shows `entryId` of `session`, valid while the session is open. */
export function originalURL(sessionId: string, entryId: string): string {
  return `media://original/${sessionId}/${encodeURIComponent(entryId)}`;
}

/** Options for building a screen-sized preview `media://preview/` URL for a host session. */
export interface PreviewUrlOptions {
  format?: PreviewFormat;
  maxDimensionPx?: number;
  thumbnailKey?: string;
}

/** The URL that streams a screen-sized preview of `entryId` from a host session. */
export function previewURL(
  sessionId: string,
  entryId: string,
  options: PreviewUrlOptions = {},
): string {
  const query = new URLSearchParams();
  if (options.maxDimensionPx !== undefined) {
    query.set('maxDimensionPx', String(options.maxDimensionPx));
  }
  if (options.format !== undefined) {
    query.set('format', options.format);
  }
  if (options.thumbnailKey !== undefined) {
    query.set('thumbnailKey', options.thumbnailKey);
  }
  const suffix = query.size > 0 ? `?${query.toString()}` : '';
  return `media://preview/${sessionId}/${encodeURIComponent(entryId)}${suffix}`;
}

/** Injectable dependencies for testing `handleMediaRequest` outside Electron. */
export interface MediaRequestDeps {
  findSession?: (sessionId: string) => Session | undefined;
  openHostStream?: HostMediaStreamOpener;
  origin?: () => string;
  thumbnailCache?: () => ThumbnailCache;
}

/** The file of the cached thumbnail `key`, marked as used so the cache keeps it. */
function serveCachedThumbnail(cache: ThumbnailCache, key: string): MediaContent {
  markUsed(cache, key);
  return { file: thumbnailFile(cache.directory, key), kind: 'file' };
}

/** The open session and entry a URL's path names, as `/<session>/<entry>`. */
function entryNamedBy(url: URL, findSession: (sessionId: string) => Session | undefined) {
  const [, sessionId = '', encoded] = url.pathname.split('/');
  const session = findSession(sessionId);
  return session && encoded ? { entryId: decodeURIComponent(encoded), session } : null;
}

// Enough for every tile of a long scroll; each is a URL and a key, a few hundred bytes.
const MAX_KNOWN_THUMBNAILS = 50_000;

/**
 * The cached thumbnails the worker found for entries whose URL does not name theirs (see
 * `listedKeyOf`), by the URL that asked. The worker checks the photo itself to find one, which
 * on a busy network share takes long enough to see, and a tile asks again each time it scrolls
 * back into view. The URL names the session and changes as the file or a refresh does, so the
 * thumbnail it found stays the one it names. A change the watcher cannot see, as most are on a
 * share, shows after a refresh, as it does in the folder. Past `MAX_KNOWN_THUMBNAILS`, the one
 * found longest ago is forgotten: a lookup uses `peek`, so it does not count as a use.
 */
const knownThumbnails = new LRUCache<string, string>({ max: MAX_KNOWN_THUMBNAILS });

/** What a local `media:` URL serves: a file on disk, or bytes the worker converted. */
type MediaContent =
  | { kind: 'file'; file: string }
  | { kind: 'bytes'; data: Uint8Array; type: string };

/**
 * The thumbnail a `media://thumbnail/` URL names: by its key, or an entry's thumbnail if it is
 * cached (see `cachedThumbnailURL`). Host sessions serve cached thumbnails straight from the
 * local 5 GB cache with no network call; cache misses return `null` (404) so the host worker
 * streams them in screen order.
 */
async function thumbnailContent(
  url: URL,
  findSession: (sessionId: string) => Session | undefined,
  getCache: () => ThumbnailCache,
): Promise<MediaContent | null> {
  const key = /^\/(?<key>[a-f\d]{64})\.webp$/u.exec(url.pathname)?.groups?.key;
  if (key) {
    return serveCachedThumbnail(getCache(), key);
  }
  const known = knownThumbnails.peek(url.href);
  if (known) {
    return serveCachedThumbnail(getCache(), known);
  }
  const named = entryNamedBy(url, findSession);
  if (!named) {
    return null;
  }

  switch (named.session.kind) {
    case 'folder': {
      const listed = listedKeyOf(url, named.entryId);
      if (listed) {
        const file = await listedThumbnailFile(getCache(), listed);
        return file ? { file, kind: 'file' } : null;
      }
      const cached = await named.session.client.call('cachedThumbnail', named.entryId);
      if (cached) {
        knownThumbnails.set(url.href, cached);
      }
      return cached ? serveCachedThumbnail(getCache(), cached) : null;
    }
    case 'host': {
      const explicitKey = url.searchParams.get('thumbnailKey');
      if (explicitKey && THUMBNAIL_KEY_PATTERN.test(explicitKey)) {
        const file = await listedThumbnailFile(getCache(), explicitKey);
        return file ? { file, kind: 'file' } : null;
      }
      const listed = listedKeyOf(url, named.entryId);
      if (listed) {
        const file = await listedThumbnailFile(getCache(), listed);
        return file ? { file, kind: 'file' } : null;
      }
      if (!named.session.client) {
        return null;
      }
      const cached = await named.session.client.call('cachedThumbnail', named.entryId);
      if (cached) {
        knownThumbnails.set(url.href, cached);
      }
      return cached ? serveCachedThumbnail(getCache(), cached) : null;
    }
    // No default
  }
}

/**
 * The original a `media://original/` URL names in an open folder. A HEIF or TIFF original is an
 * image the worker converted, which the window can show.
 */
async function folderOriginalContent(
  session: FolderSession,
  entryId: string,
): Promise<MediaContent> {
  if (needsConversion(entryId)) {
    return { ...(await session.client.call('convertedOriginal', entryId)), kind: 'bytes' };
  }
  return { file: await session.client.call('original', entryId), kind: 'file' };
}

async function localMediaResponse(
  content: MediaContent | null,
  request: Request,
  headers: Headers,
): Promise<Response> {
  switch (content?.kind) {
    case 'bytes': {
      headers.set('Content-Type', content.type);
      return new Response(request.method === 'HEAD' ? null : content.data, { headers });
    }
    case 'file': {
      return await fileResponse(content.file, request, headers);
    }
    default: {
      return new Response('', { status: NOT_FOUND });
    }
  }
}

async function originalOrPreviewResponse(options: {
  entryId: string;
  headers: Headers;
  mode: 'original' | 'preview';
  openStream: HostMediaStreamOpener;
  request: Request;
  session: Session;
  url: URL;
}): Promise<Response> {
  switch (options.session.kind) {
    case 'folder': {
      const content = await folderOriginalContent(options.session, options.entryId);
      return await localMediaResponse(content, options.request, options.headers);
    }
    case 'host': {
      return await hostMediaResponse({
        entryId: options.entryId,
        headers: options.headers,
        mode: options.mode,
        openStream: options.openStream,
        request: options.request,
        session: options.session,
        url: options.url,
      });
    }
    // No default
  }
}

/** Handles one `media:` protocol request for thumbnails, local originals, or remote host media. */
export async function handleMediaRequest(
  request: Request,
  deps: MediaRequestDeps = {},
): Promise<Response> {
  if (request.method !== 'GET' && request.method !== 'HEAD') {
    return new Response('', { status: METHOD_NOT_ALLOWED });
  }
  const findSession = deps.findSession ?? sessionWithId;
  const openStream = deps.openHostStream ?? openHostMediaStream;
  const getOrigin = deps.origin ?? rendererOrigin;
  const getCache = deps.thumbnailCache ?? mainThumbnailCache;

  const url = new URL(request.url);
  // The window draws videos to take their still images, which needs them shared with it.
  const headers = new Headers({ 'Access-Control-Allow-Origin': getOrigin() });

  try {
    switch (url.host) {
      case 'thumbnail': {
        const content = await thumbnailContent(url, findSession, getCache);
        return await localMediaResponse(content, request, headers);
      }
      case 'original':
      case 'preview': {
        const named = entryNamedBy(url, findSession);
        if (!named) {
          return new Response('', { status: NOT_FOUND });
        }
        return await originalOrPreviewResponse({
          entryId: named.entryId,
          headers,
          mode: url.host,
          openStream,
          request,
          session: named.session,
          url,
        });
      }
      default: {
        return new Response('', { status: NOT_FOUND });
      }
    }
  } catch {
    // Removed files and closed sessions are normal while browsing. A thumbnail the cache
    // trimmed is looked for again, and then made.
    knownThumbnails.delete(url.href);
    return new Response('', { status: NOT_FOUND });
  }
}

/** Serves thumbnails, local originals, and streamed host originals/previews to the window. */
export function registerMediaProtocol(): void {
  protocol.handle('media', (request) => handleMediaRequest(request));
}
