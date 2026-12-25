import { catalogDatabase } from '#database/catalog-database';
import {
  type CatalogConnections,
  type CatalogStore,
  closeConnections,
  readerConnections,
  writerConnections,
} from '#database/connections';
import { viewSources } from '#services/views/catalog-views';
import { ViewOrders, type ViewOrdersAPI } from '#services/views/view-orders';
import type { TreeChanges } from '#services/writes/write-result';
import { type Connect, connectClient } from '#threads/channels';
import {
  type CatalogHandOverAPI,
  HAND_OVER_METHODS,
  handOverWriter,
} from '#threads/hand-over-writer';
import { OUTBOX_METHODS } from '#threads/outbox-writer';
import {
  CatalogReader,
  type CatalogReaderAPI,
  READER_METHODS,
  type ReaderEvent,
} from '#threads/reader';
import {
  PLANNER_METHODS,
  trashScopePlanner,
  type TrashScopePlannerAPI,
} from '#threads/trash-scope-planner';
import { CatalogWriter } from '#threads/writer';
import type { CatalogOutboxAPI, CatalogWriterAPI, WriterEvent } from '#threads/writer-api';
import { serve, type WorkerRequest, type WorkerResponse } from '@prism/shared';

// Facets are the values a view can be filtered by, such as its cameras, with how many photos have
// each.

/** What the catalog answers its callers, whichever of its reader and writer answers each. */
export type CatalogAPI = Omit<CatalogReaderAPI, 'changed'> &
  Omit<CatalogWriterAPI, 'library' | 'useOrders'> &
  CatalogOutboxAPI &
  CatalogHandOverAPI &
  TrashScopePlannerAPI;

/** Everything a host may answer, as one host answers both a reader's calls and a writer's. */
export type HostAPI = CatalogReaderAPI &
  CatalogWriterAPI &
  CatalogOutboxAPI &
  CatalogHandOverAPI &
  TrashScopePlannerAPI;

/** What the catalog tells its callers unasked: a view has a new version. */
export type CatalogEvent = Extract<ReaderEvent, { kind: 'view' }>;

/**
 * What a host of the catalog says unasked, which its client passes on or acts on: with the
 * reader and writer on one thread, what of the tree a write changed.
 */
export type HostEvent = ReaderEvent | WriterEvent | ({ kind: 'treeChanged' } & TreeChanges);

/** What a host sends its client: an answer to a call, or an event. */
export type HostMessage = WorkerResponse | { kind: 'event'; event: HostEvent };

/**
 * What a thread hosts of the catalog of the library at `root`, kept in `files`: its writer, its
 * reader, which starts once the writer knows the library's number, the maker of the reader's
 * views' orders, which the reader starts (unless `views` is `false`, as on Prism Host), or all of
 * them, sharing their connections, for files kept in memory, which only one connection reaches.
 */
export type CatalogThreadRole = { files: CatalogStore; root: string } & (
  | { role: 'writer' }
  | { role: 'reader'; library: number; views?: boolean }
  | { role: 'views'; library: number }
  | { role: 'all'; views?: boolean }
);

/** What answers on the writer's thread: the catalog's writer, and the three beside it. */
interface WriterThread {
  writer: CatalogWriter;
  planner: TrashScopePlannerAPI;
  handOver: CatalogHandOverAPI;
}

/** The writer's thread of the library at `root`, around its `writer`. */
function writerThread(
  connections: CatalogConnections,
  root: string,
  writer: CatalogWriter,
): WriterThread {
  const library = writer.library();
  const handOver = handOverWriter({
    db: catalogDatabase(connections.index),
    library,
    write: (writes) => writer.write(writes),
  });
  const planner = trashScopePlanner(viewSources(connections, root, library));
  return { handOver, planner, writer };
}

/**
 * What answers `request` on the writer's thread: the outbox's writer, the hand-over writer, the
 * planner, or the writer.
 */
function writerOf(
  { writer, planner, handOver }: WriterThread,
  request: WorkerRequest,
): CatalogWriterAPI | CatalogOutboxAPI | CatalogHandOverAPI | TrashScopePlannerAPI {
  if (OUTBOX_METHODS.has(request.method)) {
    return writer.outbox;
  }
  if (HAND_OVER_METHODS.has(request.method)) {
    return handOver;
  }
  return PLANNER_METHODS.has(request.method) ? planner : writer;
}

/** A host of the catalog, as its thread runs it. */
export interface CatalogHost {
  serve: (request: WorkerRequest) => Promise<WorkerResponse>;
  close: () => Promise<void>;
}

/**
 * Runs the writer, the reader and (unless `views` is `false`) the view sorting on one thread,
 * with one set of connections. Because they share a thread, the reader always learns of a write
 * before any later message arrives.
 */
function hostAll(
  { files, root, views: enableViews = true }: Extract<CatalogThreadRole, { role: 'all' }>,
  emit: (event: HostEvent) => void,
): CatalogHost {
  const connections = writerConnections(files);
  // The reader needs the library's number, which the writer registers, so it comes second.
  const after: { reader?: CatalogReader } = {};
  const writer = new CatalogWriter(connections, root, (event) => {
    if (event.kind !== 'changed') {
      emit(event);
      return;
    }
    after.reader?.changed(event.onlyDetails, event.unread);
    if (event.folders.length > 0 || event.tiles.length > 0) {
      emit({ folders: event.folders, kind: 'treeChanged', tiles: event.tiles });
    }
  });
  const library = writer.library();
  const thread = writerThread(connections, root, writer);
  const orders = enableViews ? new ViewOrders(viewSources(connections, root, library)) : null;
  const reader = new CatalogReader(
    connections,
    root,
    library,
    (event) => {
      if (event.kind === 'orders') {
        writer.useOrders(event.orders);
      } else {
        emit(event);
      }
    },
    orders
      ? {
          facets: (spec) => Promise.resolve(orders.facets(spec)),
          make: (spec, generation) => Promise.resolve(orders.make(spec, generation)),
          setExcludedFolders: (folders) => {
            orders.setExcludedFolders(folders);
            return Promise.resolve();
          },
          trashFiles: (folderId, matches, choices) =>
            Promise.resolve(orders.trashFiles(folderId, matches, choices)),
          trashPlan: (folderId, matches, choices) =>
            Promise.resolve(orders.trashPlan(folderId, matches, choices)),
          unread: (spec) => Promise.resolve(orders.unread(spec)),
        }
      : null,
  );
  after.reader = reader;
  return {
    close() {
      writer.close();
      reader.close();
      closeConnections(connections);
      return Promise.resolve();
    },
    serve: (request) =>
      serve(READER_METHODS.has(request.method) ? reader : writerOf(thread, request), request),
  };
}

/**
 * The reader, which has the views' orders made on a host of their own, which `connect` starts
 * unless `views` is `false` (as on Prism Host), so its thread answers the window while a large
 * view is made.
 */
function hostReader(
  {
    files,
    library,
    root,
    views: enableViews = true,
  }: Extract<CatalogThreadRole, { role: 'reader' }>,
  emit: (event: HostEvent) => void,
  connect: Connect,
): CatalogHost {
  const connections = readerConnections(files);
  if (!enableViews) {
    const reader = new CatalogReader(connections, root, library, emit, null);
    return {
      close() {
        reader.close();
        closeConnections(connections);
        return Promise.resolve();
      },
      serve: (request) => serve(reader, request),
    };
  }
  const { channel: views, client: orders } = connectClient<ViewOrdersAPI>(
    connect,
    { files, library, role: 'views', root },
    (client, message) => client.receive(message as WorkerResponse),
  );
  const reader = new CatalogReader(connections, root, library, emit, {
    facets: (spec) => orders.call('facets', spec),
    make: (spec, generation) => orders.call('make', spec, generation),
    setExcludedFolders: (folders) => orders.call('setExcludedFolders', folders),
    trashFiles: (folderId, matches, choices) =>
      orders.call('trashFiles', folderId, matches, choices),
    trashPlan: (folderId, matches, choices) => orders.call('trashPlan', folderId, matches, choices),
    unread: (spec) => orders.call('unread', spec),
  });
  return {
    async close() {
      reader.close();
      orders.close('The catalog is closed.');
      // It finishes the order it is making before it closes its connections.
      await views.close();
      closeConnections(connections);
    },
    serve: (request) => serve(reader, request),
  };
}

/**
 * Opens what `role` says a thread hosts of the catalog; `emit` tells its client unasked, and
 * `connect` starts the hosts it starts in turn.
 */
export function openHost(
  role: CatalogThreadRole,
  emit: (event: HostEvent) => void,
  connect: Connect,
): CatalogHost {
  if (role.role === 'all') {
    return hostAll(role, emit);
  }
  if (role.role === 'reader') {
    return hostReader(role, emit, connect);
  }
  if (role.role === 'writer') {
    const connections = writerConnections(role.files);
    const writer = new CatalogWriter(connections, role.root, emit);
    const thread = writerThread(connections, role.root, writer);
    return {
      close() {
        writer.close();
        closeConnections(connections);
        return Promise.resolve();
      },
      serve: (request) => serve(writerOf(thread, request), request),
    };
  }
  const connections = readerConnections(role.files);
  const orders = new ViewOrders(viewSources(connections, role.root, role.library));
  return {
    close() {
      closeConnections(connections);
      return Promise.resolve();
    },
    serve: (request) => serve(orders, request),
  };
}
