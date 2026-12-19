import {
  outboxAPI,
  photosAPI,
  pinnedOriginalsAPI,
  trashAPI,
} from '#data/library-worker/library-api';
import { LibraryWorker } from '#data/library-worker/library-worker';
import { receiveWorkerPorts } from '#data/library-worker/worker-port-handoff';
import type { AppAPI, MainProcessAPI } from '@prism/shared';

/**
 * Everything the window can ask of the app: what the preload gives `page` from the main process,
 * and the calls `page` makes itself to the open library's worker, over the port the preload hands
 * it as the library opens.
 */
export function appAPI(
  mainProcess: MainProcessAPI,
  page: Parameters<typeof receiveWorkerPorts>[0],
): AppAPI {
  const worker = new LibraryWorker();
  receiveWorkerPorts(page, (session, port) => worker.connect(session, port));
  return {
    ...mainProcess,
    outbox: outboxAPI(mainProcess.outbox, worker),
    photos: photosAPI(mainProcess.photos, worker),
    pinnedOriginals: pinnedOriginalsAPI(worker),
    trash: trashAPI(worker),
  };
}
