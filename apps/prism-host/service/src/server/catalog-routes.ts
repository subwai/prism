import type { HostLibraryRuntime } from '#library/host-library';
import { catchUpResultToWireResponse } from '#server/change-page-wire';
import type { HostRouteContext } from '#server/routes';
import {
  buildSnapshotResponseHeaders,
  evaluateSnapshotDownloadRequest,
} from '#snapshots/snapshot-headers';
import {
  CatalogChangesRequestSchema,
  EntryNumbersRequestSchema,
  type EntryNumbersResponse,
  HOST_API_VERSION,
  PRISM_HEADERS,
  type SyncServerRequest,
  type SyncServerResponse,
} from '@prism/sync';
import { createReadStream } from 'node:fs';
import { Readable } from 'node:stream';

const API_VERSION_HEADERS = {
  [PRISM_HEADERS.apiVersion]: String(HOST_API_VERSION),
};
const SNAPSHOT_STREAM_HIGH_WATER_MARK = 64 * 1024;

function sendJson(response: SyncServerResponse, status: number, body: unknown): void {
  response.sendJson(status, body, API_VERSION_HEADERS);
}

function requireLibraryRuntime(
  context: HostRouteContext,
  response: SyncServerResponse,
): HostLibraryRuntime | null {
  const runtime = context.getLibraryRuntime();
  if (!runtime) {
    response.sendError(503, 'No photo library root is configured on this host yet.');
    return null;
  }
  return runtime;
}

/** Handles `GET /api/v1/catalog/snapshot/meta`. */
export async function handleSnapshotMetaRoute(
  context: HostRouteContext,
  request: SyncServerRequest,
  response: SyncServerResponse,
): Promise<void> {
  if (request.method !== 'GET') {
    response.sendError(405, 'Method not allowed.');
    return;
  }
  const runtime = requireLibraryRuntime(context, response);
  if (!runtime) {
    return;
  }
  sendJson(response, 200, await runtime.snapshots.ensureMetadata());
}

/** Handles `GET` / `HEAD /api/v1/catalog/snapshot` with resumable HTTP `Range` + `If-Match`. */
export async function handleSnapshotDownloadRoute(
  context: HostRouteContext,
  request: SyncServerRequest,
  response: SyncServerResponse,
): Promise<void> {
  if (request.method !== 'GET' && request.method !== 'HEAD') {
    response.sendError(405, 'Method not allowed.');
    return;
  }
  const runtime = requireLibraryRuntime(context, response);
  if (!runtime) {
    return;
  }

  const lease = await runtime.snapshots.acquireSnapshot();
  try {
    const plan = evaluateSnapshotDownloadRequest(request.headers, lease.metadata);
    switch (plan.kind) {
      case 'precondition-failed': {
        response.sendError(412, plan.message);
        return;
      }
      case 'range-not-satisfiable': {
        response.sendJson(
          416,
          { error: 'Requested byte range is not satisfiable.' },
          {
            ...API_VERSION_HEADERS,
            'accept-ranges': 'bytes',
            'content-range': `bytes */${plan.totalBytes}`,
          },
        );
        return;
      }
      case 'full':
      case 'partial': {
        const isPartial = plan.kind === 'partial';
        const contentLength = plan.totalBytes === 0 ? 0 : plan.end - plan.start + 1;
        const headers = buildSnapshotResponseHeaders({
          contentLength,
          contentRange: isPartial
            ? { end: plan.end, start: plan.start, total: plan.totalBytes }
            : null,
          meta: lease.metadata,
        });
        const status = isPartial ? 206 : 200;
        if (request.method === 'HEAD' || contentLength === 0) {
          await response.sendStream(status, Readable.from([]), headers);
          return;
        }
        const stream = createReadStream(lease.filePath, {
          end: plan.end,
          highWaterMark: SNAPSHOT_STREAM_HIGH_WATER_MARK,
          start: plan.start,
        });
        await response.sendStream(status, stream, headers);
        return;
      }
      default: {
        plan satisfies never;
      }
    }
  } finally {
    lease.release();
  }
}

/** Handles `POST /api/v1/catalog/changes` with paged 4,096-row indexed catch-up reads. */
export async function handleCatalogChangesRoute(
  context: HostRouteContext,
  request: SyncServerRequest,
  response: SyncServerResponse,
): Promise<void> {
  if (request.method !== 'POST') {
    response.sendError(405, 'Method not allowed.');
    return;
  }
  const runtime = requireLibraryRuntime(context, response);
  if (!runtime) {
    return;
  }

  const body = await request.readJson(CatalogChangesRequestSchema);
  const [result, meta] = await Promise.all([
    runtime.library.catalog.call('readChangesSince', {
      cursor: body.cursor,
      expectedEpoch: body.catalogEpoch,
      limit: body.limit,
      sinceChangeNumber: body.sinceChangeNumber,
      upToChangeNumber: body.upToChangeNumber,
    }),
    runtime.readCatalogMeta(),
  ]);

  const wire = catchUpResultToWireResponse({
    fromChangeNumber: body.sinceChangeNumber,
    latestChangeNumber: meta?.changeNumber,
    minRetainedChangeNumber: meta?.minRetainedChangeNumber,
    result,
  });
  sendJson(response, 200, wire);
}

/** Handles `POST /api/v1/catalog/entry-numbers`; see `EntryNumbersRequestSchema`. */
export async function handleEntryNumbersRoute(
  context: HostRouteContext,
  request: SyncServerRequest,
  response: SyncServerResponse,
): Promise<void> {
  if (request.method !== 'POST') {
    response.sendError(405, 'Method not allowed.');
    return;
  }
  const runtime = requireLibraryRuntime(context, response);
  if (!runtime) {
    return;
  }
  const { paths } = await request.readJson(EntryNumbersRequestSchema);
  const files: EntryNumbersResponse['files'] = [];
  for (const path of paths) {
    const found = runtime.findEntryByPath(path);
    if (found && found.size !== null && found.modifiedMs !== null) {
      files.push({ entry: found.entry, modifiedMs: found.modifiedMs, path, size: found.size });
    }
  }
  sendJson(response, 200, { files } satisfies EntryNumbersResponse);
}
