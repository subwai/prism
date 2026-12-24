import { threadHost } from '#threads/channels';
import { type CatalogThreadRole, openHost } from '#threads/host';
import type { WorkerRequest } from '@prism/shared';
import { parentPort, workerData } from 'node:worker_threads';

/**
 * Runs the part of the catalog this worker thread was started for: its writer, its reader, the
 * maker of the reader's views, or all of them. `script` is the file the thread runs, which the
 * threads this one starts run too.
 */
export function runCatalogThread(script: string): void {
  if (!parentPort) {
    throw new Error('Start the catalog as a worker thread.');
  }
  const port = parentPort;
  const host = openHost(
    workerData as CatalogThreadRole,
    (event) => port.postMessage({ event, kind: 'event' }),
    threadHost(script),
  );

  // Requests come from the thread that opened the catalog, which checked what the window or a
  // device sent, or from the reader.
  port.on('message', (request: WorkerRequest | { close: true }) => {
    if ('close' in request) {
      host.close().then(() => port.close());
      return;
    }
    // Most calls answer at once, before the next request is read; opening or making a view again
    // answers once it is made, while the reader answers the reads after it.
    host.serve(request).then((response) => port.postMessage(response));
  });
}
