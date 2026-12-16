import { WorkerClient, type WorkerResponse } from '@prism/shared';
import type { PageToHandOver } from '@prism/sync';
import path from 'node:path';
import { Worker } from 'node:worker_threads';

/** What the hand-over thread opens: this Mac's catalog of the share, and its thumbnails. */
export interface HandOverThreadData {
  catalogFile: string;
  /** The share's library folder, by its canonical path, as the catalog names the library. */
  root: string;
  thumbnailDirectory: string;
}

/** What the hand-over thread answers. */
export interface HandOverThreadAPI {
  /** Whether the catalog holds a library at the folder. */
  hasLibrary: () => boolean;
  /** How many files are left to send after `resumeFrom`; `''` counts them all. */
  countLeft: (resumeFrom: string) => number;
  /** The page after `resumeFrom`, with each file's cached thumbnail. */
  readPage: (resumeFrom: string) => Promise<PageToHandOver>;
}

/** The hand-over thread, and how to stop it. */
export interface HandOverThread {
  calls: WorkerClient<HandOverThreadAPI>;
  close: () => Promise<void>;
}

/** Starts the hand-over thread, built beside main's own entry file. */
export function startHandOverThread(data: HandOverThreadData): HandOverThread {
  const worker = new Worker(path.join(import.meta.dirname, 'hand-over-thread.js'), {
    workerData: data,
  });
  const calls = new WorkerClient<HandOverThreadAPI>((request) => {
    // eslint-disable-next-line unicorn/require-post-message-target-origin -- A worker thread has no targetOrigin.
    worker.postMessage(request);
  });
  worker.on('message', (response: WorkerResponse) => calls.receive(response));
  return {
    calls,
    close: async () => {
      // eslint-disable-next-line unicorn/require-post-message-target-origin -- A worker thread has no targetOrigin.
      worker.postMessage({ close: true });
      await new Promise((resolve) => {
        worker.once('exit', resolve);
      });
    },
  };
}
