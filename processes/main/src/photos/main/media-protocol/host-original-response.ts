import type { PinnedCopy } from '#photos/host-config';
import {
  hostMediaResponse,
  type HostMediaStreamOpener,
} from '#photos/main/media-protocol/host-media-response';
import {
  localMediaResponse,
  type MediaContent,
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
  mode: 'original' | 'preview';
  openStream: HostMediaStreamOpener;
  request: Request;
  session: HostSession;
  url: URL;
}): Promise<Response> {
  const { entryId, headers, request, session } = options;
  const copy = (await session.pinnedCopy?.(entryId).catch(() => null)) ?? null;
  const serveCopy = async (held: PinnedCopy) =>
    await localMediaResponse(await pinnedCopyContent(session, entryId, held), request, headers);
  if (copy?.isCurrent) {
    return await serveCopy(copy);
  }
  const streamed = await hostMediaResponse(options);
  return copy && UNREACHABLE_STATUSES.has(streamed.status) ? await serveCopy(copy) : streamed;
}

/**
 * The copy this Mac keeps of a pinned original. A HEIF or TIFF photo is converted by the host
 * worker, as it is for a folder library, since the window can't show it.
 */
async function pinnedCopyContent(
  session: HostSession,
  entryId: string,
  copy: PinnedCopy,
): Promise<MediaContent> {
  if (needsConversion(entryId) && session.client) {
    return { ...(await session.client.call('convertedOriginal', entryId)), kind: 'bytes' };
  }
  return { file: copy.file, kind: 'file' };
}
