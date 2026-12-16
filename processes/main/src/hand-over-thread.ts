import { readPageToHandOver } from '#hosts/hand-over/page-reader';
import type { HandOverThreadData } from '#hosts/hand-over/thread-api';
import { HandOverSource } from '@prism/catalog';
import { serve, type WorkerRequest } from '@prism/shared';
import { parentPort, workerData } from 'node:worker_threads';

if (!parentPort) {
  throw new Error('Start the hand-over as a worker thread.');
}
const port = parentPort;
// Reads the pages a hand-over sends from this Mac's catalog of the share, on a connection and a
// thread of its own: a page takes a few milliseconds of SQLite, and the slowest about 40 ms, which
// main's event loop would feel and the window's reads would wait behind.
const { catalogFile, root, thumbnailDirectory } = workerData as HandOverThreadData;
const source = HandOverSource.open(catalogFile, root);
const api = {
  countLeft: (resumeFrom: string) => source?.countLeft(resumeFrom) ?? 0,
  hasLibrary: () => source !== null,
  readPage: (resumeFrom: string) => {
    if (!source) {
      throw new Error('This Mac’s catalog holds no library at that folder.');
    }
    return readPageToHandOver({ root, source, thumbnailDirectory }, resumeFrom);
  },
};

port.on('message', (request: WorkerRequest | { close: true }) => {
  if ('close' in request) {
    source?.close();
    port.close();
    return;
  }
  serve(api, request).then((response) => port.postMessage(response));
});
