import { toHostWork } from '#hosts/hand-over/page-reader';
import { toShareWork } from '#hosts/hand-over/share-copier';
import type { HandOverThreadData } from '#hosts/hand-over/thread-api';
import { serve, type WorkerRequest } from '@prism/shared';
import { parentPort, workerData } from 'node:worker_threads';

if (!parentPort) {
  throw new Error('Start the hand-over as a worker thread.');
}
const port = parentPort;

/** The work of the one hand-over this thread does; see `thread-api.ts`. */
function workOf(data: HandOverThreadData) {
  switch (data.kind) {
    case 'to-host': {
      return toHostWork(data);
    }
    case 'to-share': {
      return toShareWork(data);
    }
    default: {
      return data satisfies never;
    }
  }
}

const work = workOf(workerData as HandOverThreadData);

port.on('message', (request: WorkerRequest | { close: true }) => {
  if ('close' in request) {
    work.close();
    port.close();
    return;
  }
  serve(work.api, request).then((response) => port.postMessage(response));
});
