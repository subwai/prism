import type { OriginalPlace, PinnedCopy } from '#photos/host-config';
import {
  hostMediaResponse,
  type HostMediaResponseOptions,
  type HostMediaStreamOpener,
} from '#photos/main/media-protocol/host-media-response';
import {
  localMediaResponse,
  type MediaContent,
  type OriginalMode,
  sizeToShow,
  wantsUnedited,
} from '#photos/main/media-protocol/local-media-response';
import type { HostSession } from '#photos/main/sessions';
import { needsConversion } from '@prism/shared';

/**
 * What a host stream answers when the host or its library can't be reached, rather than when it
 * refused: a connection that failed, the host's library offline, or a host that took too long.
 */
const UNREACHABLE_STATUSES = new Set([502, 503, 504]);

/**
 * An original or preview of a library on a host. The copy this Mac keeps of a pinned original is
 * served at once with no network call while it is the version the catalog lists; an older copy
 * only when the host can't be reached, as something to show is better than nothing.
 */
export async function hostOriginalResponse(options: {
  entryId: string;
  headers: Headers;
  mode: OriginalMode;
  openStream: HostMediaStreamOpener;
  request: Request;
  session: HostSession;
  url: URL;
}): Promise<Response> {
  const { entryId, headers, mode, request, session, url } = options;
  const copy = (await session.pinnedCopy?.(entryId).catch(() => null)) ?? null;
  const serveCopy = async (held: PinnedCopy) =>
    await localMediaResponse(
      await pinnedCopyContent({ copy: held, entryId, mode, session, url }),
      request,
      headers,
    );
  if (copy?.isCurrent) {
    return await serveCopy(copy);
  }
  const streamed = await streamFromHost(options);
  return copy && UNREACHABLE_STATUSES.has(streamed.status) ? await serveCopy(copy) : streamed;
}

/**
 * Where the worker says to read the original from. Without its edits, a photo such as a JPEG is
 * shown from its own file, which needs no conversion.
 */
async function locateOriginal({
  entryId,
  session,
  url,
}: {
  entryId: string;
  session: HostSession;
  url: URL;
}): Promise<OriginalPlace | null> {
  const place = await session.locateOriginal(entryId);
  return place && wantsUnedited(url)
    ? { ...place, needsConversion: needsConversion(entryId) }
    : place;
}

/**
 * Streams the original from the host the worker says to read it from. A host can go away while it
 * answers, so once it can't be reached the worker, which may have found another, is asked again.
 */
async function streamFromHost(
  options: Omit<HostMediaResponseOptions, 'place'> & { entryId: string; session: HostSession },
): Promise<Response> {
  const { headers } = options;
  const place = await locateOriginal(options);
  if (!place) {
    return new Response('', { headers, status: 404 });
  }
  const streamed = await hostMediaResponse({ ...options, place });
  if (!UNREACHABLE_STATUSES.has(streamed.status)) {
    return streamed;
  }
  const placeNow = await locateOriginal(options);
  return placeNow && placeNow.hostId !== place.hostId
    ? await hostMediaResponse({ ...options, place: placeNow })
    : streamed;
}

/**
 * The copy this Mac keeps of a pinned original. A photo the window can't show from its file is
 * converted by the host worker, as it is for a folder library.
 */
async function pinnedCopyContent({
  copy,
  entryId,
  mode,
  session,
  url,
}: {
  copy: PinnedCopy;
  entryId: string;
  mode: OriginalMode;
  session: HostSession;
  url: URL;
}): Promise<MediaContent> {
  return copy.needsConversion && session.client
    ? await session.client.call('originalToShow', entryId, sizeToShow(mode), wantsUnedited(url))
    : { file: copy.file, kind: 'file' };
}
