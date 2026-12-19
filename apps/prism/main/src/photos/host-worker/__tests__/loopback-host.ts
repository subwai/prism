import {
  answerOriginal,
  isOriginalRequest,
  type OriginalBytes,
} from '#photos/host-worker/__tests__/loopback-originals';
import { pageToWireResponse } from '#photos/host-worker/__tests__/loopback-wire';
import {
  buildSnapshotFromFile,
  Catalog,
  prepareHostCatalog,
  STANDALONE_ROOT,
} from '@prism/catalog';
import {
  type CatalogChangesRequest,
  CatalogChangesRequestSchema,
  type CatalogChangesResponse,
  CHANGE_FORMAT_VERSION,
  clampByteRange,
  encodeBinaryFrame,
  formatContentRangeHeader,
  generateDeviceIdentity,
  HOST_API_PATHS,
  HOST_API_VERSION,
  type HostCapabilities,
  type HostEvent,
  Http2SyncServer,
  parseByteRangeHeader,
  PRISM_HEADERS,
  SNAPSHOT_FORMAT_VERSION,
  type SnapshotMetadata,
  type SyncEventSink,
  type SyncServerRequest,
  type SyncServerResponse,
  type ThumbnailStreamItem,
  ThumbnailStreamRequestSchema,
} from '@prism/sync';
import { createHash } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import path from 'node:path';
import { Readable } from 'node:stream';

interface LoopbackHostControl {
  capabilitiesOverride?: Partial<HostCapabilities>;
  /** The originals, for `GET /api/v1/originals/<entry>`; see `OriginalBytes`. */
  originalBytes?: OriginalBytes;
  /** Optional custom handler for `POST /api/v1/thumbnails/stream`. */
  onThumbnailStream?: (
    items: readonly ThumbnailStreamItem[],
    request: SyncServerRequest,
    response: SyncServerResponse,
  ) => Promise<void>;
}

export interface LoopbackHostFixture {
  catalog: Catalog;
  catalogFile: string;
  clientIdentity: ReturnType<typeof generateDeviceIdentity>;
  close: () => Promise<void>;
  control: LoopbackHostControl;
  hostIdentity: ReturnType<typeof generateDeviceIdentity>;
  libraryId: string;
  port: number;
  pushEvent: (event: HostEvent) => Promise<void>;
  rebuildSnapshot: () => Promise<SnapshotMetadata>;
  snapshotRequests: { range?: string }[];
  thumbnailRequests: ThumbnailStreamItem[][];
  /** The originals asked for, by entry number, in the order asked. */
  originalRequests: number[];
}

/** Starts a loopback pinned-mTLS `Http2SyncServer` backed by a real `@prism/catalog` instance. */
export async function startLoopbackHost(directory: string): Promise<LoopbackHostFixture> {
  const hostIdentity = generateDeviceIdentity({ commonName: 'loopback-host' });
  const clientIdentity = generateDeviceIdentity({ commonName: 'loopback-client' });
  const catalogFile = path.join(directory, 'host-source.db');
  const snapshotFile = path.join(directory, 'host-snapshot.db.zst');
  const libraryId = 'lib-loopback-1';

  const prepared = prepareHostCatalog(catalogFile);
  if (prepared.kind !== 'ready') {
    throw new Error('Expected ready host catalog in test.');
  }
  const catalog = Catalog.inProcess(prepared.files, STANDALONE_ROOT, { views: false });
  const eventSinks = new Set<SyncEventSink>();
  const snapshotRequests: { range?: string }[] = [];
  const thumbnailRequests: ThumbnailStreamItem[][] = [];
  const originalRequests: number[] = [];
  const control: LoopbackHostControl = {};

  let snapshotBytes = Buffer.alloc(0);
  let snapshotMeta: SnapshotMetadata | null = null;

  async function rebuildSnapshot(): Promise<SnapshotMetadata> {
    await catalog.committed();
    const built = await buildSnapshotFromFile(catalogFile, { outputFile: snapshotFile });
    snapshotBytes = await readFile(snapshotFile);
    const sha256 = createHash('sha256').update(snapshotBytes).digest('hex');
    snapshotMeta = {
      catalogEpoch: built.epoch,
      changeNumber: built.changeNumber,
      compressedBytes: snapshotBytes.byteLength,
      compression: 'zstd',
      createdMs: Date.now(),
      formatVersion: SNAPSHOT_FORMAT_VERSION,
      libraryId,
      migrations: built.migrations,
      rawBytes: built.rawBytes,
      sha256,
    };
    return snapshotMeta;
  }

  async function handleSnapshotDownload(
    request: SyncServerRequest,
    response: SyncServerResponse,
  ): Promise<void> {
    const meta = snapshotMeta ?? (await rebuildSnapshot());
    const rawRange = typeof request.headers.range === 'string' ? request.headers.range : undefined;
    snapshotRequests.push({ range: rawRange });

    const ifMatch =
      typeof request.headers['if-match'] === 'string' ? request.headers['if-match'] : undefined;
    if (ifMatch && ifMatch !== `"${meta.sha256}"`) {
      response.sendError(412, 'Snapshot hash changed.');
      return;
    }

    const parsedRange = rawRange ? parseByteRangeHeader(rawRange) : null;
    const clamped = parsedRange
      ? clampByteRange(parsedRange, snapshotBytes.byteLength)
      : { end: snapshotBytes.byteLength - 1, kind: 'ok' as const, start: 0 };
    if (clamped.kind !== 'ok') {
      response.sendError(416, 'Range not satisfiable.');
      return;
    }

    const slice = snapshotBytes.subarray(clamped.start, clamped.end + 1);
    const headers: Record<string, string> = {
      [PRISM_HEADERS.catalogEpoch]: meta.catalogEpoch,
      [PRISM_HEADERS.changeNumber]: String(meta.changeNumber),
      [PRISM_HEADERS.snapshotFormat]: String(meta.formatVersion),
      [PRISM_HEADERS.snapshotSha256]: meta.sha256,
      'accept-ranges': 'bytes',
      ...(parsedRange
        ? {
            'content-range': formatContentRangeHeader({
              end: clamped.end,
              start: clamped.start,
              total: snapshotBytes.byteLength,
            }),
          }
        : {}),
    };
    await response.sendStream(parsedRange ? 206 : 200, Readable.from([slice]), headers);
  }

  async function handleCatalogChanges(
    request: SyncServerRequest,
    response: SyncServerResponse,
  ): Promise<void> {
    const body: CatalogChangesRequest = await request.readJson(CatalogChangesRequestSchema);
    const result = await catalog.call('readChangesSince', {
      cursor: body.cursor,
      expectedEpoch: body.catalogEpoch,
      limit: body.limit,
      sinceChangeNumber: body.sinceChangeNumber,
      upToChangeNumber: body.upToChangeNumber,
    });
    if (result.kind === 'requiresSnapshot') {
      response.sendJson(200, {
        catalogEpoch: result.epoch,
        entries: [],
        folderRatings: [],
        folders: [],
        formatVersion: CHANGE_FORMAT_VERSION,
        fromChangeNumber: body.sinceChangeNumber,
        hasMore: false,
        latestChangeNumber: result.currentChangeNumber,
        minRetainedChangeNumber: result.minRetainedChangeNumber,
        removed: [],
        requiresSnapshot: true,
        requiresSnapshotReason: result.reason,
        toChangeNumber: result.currentChangeNumber,
      } satisfies CatalogChangesResponse);
      return;
    }
    response.sendJson(200, pageToWireResponse(result.page, body.sinceChangeNumber));
  }

  async function handleThumbnailStream(
    request: SyncServerRequest,
    response: SyncServerResponse,
  ): Promise<void> {
    const body = await request.readJson(ThumbnailStreamRequestSchema);
    thumbnailRequests.push(body.items);
    if (control.onThumbnailStream) {
      await control.onThumbnailStream(body.items, request, response);
      return;
    }
    const frames = body.items.map((item) => {
      const payload = Buffer.from(`webp:${item.entry}:${item.thumbnailKey}`, 'utf8');
      return encodeBinaryFrame(
        {
          byteLength: payload.byteLength,
          contentType: 'image/webp',
          entry: item.entry,
          kind: 'thumbnail',
          thumbnailKey: item.thumbnailKey,
        },
        payload,
      );
    });
    await response.sendStream(200, Readable.from(frames), {
      'content-type': 'application/octet-stream',
    });
  }

  const server = await Http2SyncServer.listen({
    authorize: ({ peerFingerprint }) => peerFingerprint === clientIdentity.fingerprint,
    handler: async (request, response) => {
      switch (request.path) {
        case HOST_API_PATHS.capabilities: {
          const meta = await catalog.call('catalogMeta');
          response.sendJson(200, {
            apiVersions: [HOST_API_VERSION],
            catalogEpoch: meta?.epoch ?? null,
            catalogMigrations: snapshotMeta?.migrations ?? [],
            changeFormats: [CHANGE_FORMAT_VERSION],
            hostRole: 'read-only',
            libraryId,
            noteFormats: [],
            prismVersion: '0.20.3',
            snapshotFormats: [SNAPSHOT_FORMAT_VERSION],
            ...control.capabilitiesOverride,
          } satisfies HostCapabilities);
          return;
        }
        case HOST_API_PATHS.snapshotMeta: {
          response.sendJson(200, snapshotMeta ?? (await rebuildSnapshot()));
          return;
        }
        case HOST_API_PATHS.snapshotDownload: {
          await handleSnapshotDownload(request, response);
          return;
        }
        case HOST_API_PATHS.catalogChanges: {
          await handleCatalogChanges(request, response);
          return;
        }
        case HOST_API_PATHS.thumbnailsStream: {
          await handleThumbnailStream(request, response);
          return;
        }
        case HOST_API_PATHS.events: {
          const sink = response.openEventStream();
          eventSinks.add(sink);
          await sink.closed;
          eventSinks.delete(sink);
          return;
        }
        default: {
          if (isOriginalRequest(request)) {
            const { originalBytes } = control;
            await answerOriginal({ originalBytes, request, requests: originalRequests, response });
            return;
          }
          response.sendError(404, 'Not found');
        }
      }
    },
    identity: hostIdentity,
  });

  return {
    catalog,
    catalogFile,
    clientIdentity,
    close: async () => {
      for (const sink of eventSinks) {
        sink.close();
      }
      await server.close();
      await catalog.close();
    },
    control,
    hostIdentity,
    libraryId,
    originalRequests,
    port: server.address.port,
    pushEvent: async (event) => {
      for (const sink of eventSinks) {
        await sink.send(event);
      }
    },
    rebuildSnapshot,
    snapshotRequests,
    thumbnailRequests,
  };
}
