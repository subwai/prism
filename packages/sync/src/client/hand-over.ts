import { type HandOverPage, HandOverStateSchema } from '#protocol/hand-over';
import { PRISM_HEADERS } from '#protocol/headers';
import { HOST_API_PATHS } from '#protocol/primitives';
import { DETAILS_FORMAT_VERSION, HOST_API_VERSION } from '#protocol/versions';
import type { SyncTransportClient } from '#transport/types';

// How a Mac hands its catalog of a library to the library's host, a page at a time, in the steps
// `protocol/hand-over.ts` describes. The Mac's catalog and thumbnails live with the caller, which
// reads each page; this only talks to the host.

const API_VERSION_HEADERS = { [PRISM_HEADERS.apiVersion]: String(HOST_API_VERSION) };
/** A page of 250 files with thumbnails is about 4 MB, which a slow upload takes a while to send. */
const PAGE_TIMEOUT_MS = 120_000;

/** A page as the caller reads it from its catalog, before it is named and sent. */
export type PageToHandOver = Omit<HandOverPage, 'detailsFormat' | 'handOverId'>;

export interface HandOverOptions {
  client: SyncTransportClient;
  /** Names the hand-over, so one cut off carries on where the host's last kept page stopped. */
  handOverId: string;
  /** Reads the page after `resumeFrom`, which is `''` for the first. */
  readPage: (resumeFrom: string) => Promise<PageToHandOver>;
  /** Hears each page the host kept, with how many files it held. */
  onPageKept?: (files: number) => void;
  signal?: AbortSignal;
}

/** How a hand-over ended. */
export type HandOverEnd =
  /** Every page reached the host, `files` of them in this run. */
  | { kind: 'handed-over'; files: number }
  /** The host reads none of the details formats this build writes; nothing was sent. */
  | { kind: 'host-needs-update' };

/**
 * Hands the caller's catalog to the host, page by page, carrying on from where the host's last
 * kept page of the same hand-over stopped. Throws if the host can't be reached or refuses a page;
 * calling it again carries on.
 */
export async function handOverCatalog(options: HandOverOptions): Promise<HandOverEnd> {
  const { client, handOverId, signal } = options;
  const { body: state } = await client.requestJson({
    headers: API_VERSION_HEADERS,
    method: 'GET',
    path: HOST_API_PATHS.handOver,
    schema: HandOverStateSchema,
    signal,
  });
  if (!state.readableDetailsFormats.includes(DETAILS_FORMAT_VERSION)) {
    return { kind: 'host-needs-update' };
  }
  const isUnfinished = state.handOverId === handOverId && !state.isFinished;
  let resumeFrom = isUnfinished ? (state.resumeFrom ?? '') : '';
  let files = 0;
  for (;;) {
    signal?.throwIfAborted();
    const page = await options.readPage(resumeFrom);
    await client.requestJson({
      body: { ...page, detailsFormat: DETAILS_FORMAT_VERSION, handOverId },
      headers: API_VERSION_HEADERS,
      method: 'POST',
      path: HOST_API_PATHS.handOverPages,
      schema: HandOverStateSchema,
      signal,
      timeoutMs: PAGE_TIMEOUT_MS,
    });
    files += page.files.length;
    options.onPageKept?.(page.files.length);
    if (page.isLast) {
      return { files, kind: 'handed-over' };
    }
    ({ resumeFrom } = page);
  }
}
