import { fileResponse } from '#photos/main/media-protocol/file-response';

const NOT_FOUND = 404;

/** What a local `media:` URL serves: a file on disk, or bytes the worker converted. */
export type MediaContent =
  | { kind: 'file'; file: string }
  | { kind: 'bytes'; data: Uint8Array; type: string };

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
