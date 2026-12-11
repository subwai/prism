import { type HostRole, openHost, threadHost } from '@prism/catalog';
import type { WorkerRequest } from '@prism/shared';
import { parentPort, workerData } from 'node:worker_threads';

if (!parentPort) {
  throw new Error('Start the host catalog as a worker thread.');
}
const port = parentPort;

// Runs the host catalog's writer or reader on its own Node worker thread so catalog queries and
// change feeds never block the HTTP/2 server event loop. Views stay disabled on Prism Host.
const host = openHost(
  workerData as HostRole,
  (event) => port.postMessage({ event, kind: 'event' }),
  threadHost(import.meta.filename),
);

port.on('message', (request: WorkerRequest | { close: true }) => {
  if ('close' in request) {
    host.close().then(() => port.close());
    return;
  }
  host.serve(request).then((response) => port.postMessage(response));
});
