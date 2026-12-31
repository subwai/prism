import { fileResponse } from '#photos/main/media-protocol/file-response';
import type { OriginalSize, OriginalToShow } from '@prism/shared';

const NOT_FOUND = 404;

/** What a local `media:` URL serves: a file on disk, or bytes the worker converted. */
export type MediaContent = OriginalToShow;

/** What a URL names: `media://original/` a photo or video whole, `media://preview/` screen-sized. */
export type OriginalMode = 'original' | 'preview';

/** The size a photo is converted to for a URL of `mode`. */
export function sizeToShow(mode: OriginalMode): OriginalSize {
  return mode === 'preview' ? 'preview' : 'full';
}

/**
 * Whether `url` asks for a photo as it was before the edits made to it in Lightroom, for the
 * viewer's before and after.
 */
export function wantsUnedited(url: URL): boolean {
  return url.searchParams.get('unedited') === '1';
}

/** Serves `content` from this Mac, or answers 404 when there is none. */
export async function localMediaResponse(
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
