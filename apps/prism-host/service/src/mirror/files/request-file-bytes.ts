import {
  type FileBytesRequest,
  type FileState,
  OPERATION_API_PATHS,
  type SyncStreamResponse,
  type SyncTransportClient,
} from '@prism/sync';

/** How long the primary may send nothing before the download is given up. */
const STALL_MS = 2 * 60 * 1000;

export type FileBytesAnswer =
  | { chunks: AsyncIterable<Buffer>; kind: 'bytes' }
  /**
   * The primary no longer has the file at this path in this state. An entry the mirror hasn't
   * reached yet says what became of it.
   */
  | { kind: 'changed' }
  /** The primary has the file but couldn't read it. */
  | { kind: 'unreadable' };

/**
 * Asks the primary for `ranges` of the file at `path`, as one stream. Throws if the primary can't
 * be reached, or its library is offline.
 */
export async function requestFileBytes(options: {
  client: SyncTransportClient;
  path: string;
  ranges: FileBytesRequest['ranges'];
  signal: AbortSignal;
  /** The file as the mirror expects it, so it never gets bytes of another version. */
  state: FileState;
}): Promise<FileBytesAnswer> {
  const { client, path, ranges, state } = options;
  const stall = new AbortController();
  const stallTimer = setTimeout(() => {
    stall.abort(new Error('The primary stopped sending.'));
  }, STALL_MS);
  const body: FileBytesRequest = {
    expectedModifiedTimeMs: state.modifiedTimeMs,
    expectedSizeBytes: state.sizeBytes,
    path,
    ranges,
  };
  let response: SyncStreamResponse;
  try {
    response = await client.openStream({
      body: JSON.stringify(body),
      headers: { 'content-type': 'application/json' },
      method: 'POST',
      path: OPERATION_API_PATHS.fileBytes,
      signal: AbortSignal.any([options.signal, stall.signal]),
    });
  } catch (error) {
    clearTimeout(stallTimer);
    throw error;
  }
  if (response.status === 200) {
    return { chunks: readChunks(response, stallTimer), kind: 'bytes' };
  }
  clearTimeout(stallTimer);
  response.close();
  switch (response.status) {
    case 404:
    case 412: {
      return { kind: 'changed' };
    }
    case 503: {
      throw new Error('The primary’s library is offline.');
    }
    default: {
      return { kind: 'unreadable' };
    }
  }
}

async function* readChunks(
  response: SyncStreamResponse,
  stallTimer: NodeJS.Timeout,
): AsyncGenerator<Buffer> {
  try {
    for await (const chunk of response.body as AsyncIterable<Buffer>) {
      stallTimer.refresh();
      yield chunk;
    }
  } finally {
    clearTimeout(stallTimer);
    response.close();
  }
}
