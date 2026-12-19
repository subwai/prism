import type { CatalogHandOverState } from '@prism/catalog';
import { WorkerClient, type WorkerResponse } from '@prism/shared';
import type { PageToHandOver } from '@prism/sync';
import path from 'node:path';
import { Worker } from 'node:worker_threads';

// The hand-over thread reads and writes catalogs on connections of its own, off main's event loop:
// a page takes a few milliseconds of SQLite, and the slowest about 40 ms, which main would feel and
// the window's reads would wait behind. It does one hand-over, of either kind, then closes.

/** A hand-over of this Mac's catalog of the share to a host: the catalog, and its thumbnails. */
export interface ToHostThreadData {
  kind: 'to-host';
  catalogFile: string;
  /** The share's library folder, by its canonical path, as the catalog names the library. */
  root: string;
  thumbnailDirectory: string;
}

/** A hand-over of this Mac's copy of a host's catalog to its catalog of the share. */
export interface ToShareThreadData {
  kind: 'to-share';
  /** The copy of the host's catalog that this Mac keeps for the library on the host. */
  hostCatalogFile: string;
  /** The catalog this Mac keeps of libraries it reads from folders and shares. */
  shareCatalogFile: string;
  /** The share's library folder, by its canonical path. */
  shareRoot: string;
}

export type HandOverThreadData = ToHostThreadData | ToShareThreadData;

/** What the thread answers for a hand-over to a host. */
export interface ToHostThreadAPI {
  /** Whether the catalog holds a library at the folder. */
  hasLibrary: () => boolean;
  /** How many files are left to send after `resumeFrom`; `''` counts them all. */
  countLeft: (resumeFrom: string) => number;
  /** The page after `resumeFrom`, with each file's cached thumbnail. */
  readPage: (resumeFrom: string) => Promise<PageToHandOver>;
}

/** A page the thread kept in the share's catalog. */
export interface CopiedPage {
  files: number;
  /** Where the next page starts. */
  resumeFrom: string;
  isLast: boolean;
}

/** What the thread answers for a hand-over to the share. */
export interface ToShareThreadAPI {
  /** Whether the host's catalog holds its library. */
  hasLibrary: () => boolean;
  /** How many files are left to copy after `resumeFrom`; `''` counts them all. */
  countLeft: (resumeFrom: string) => number;
  /** How far the share library's last hand-over got. */
  state: () => CatalogHandOverState;
  /** Copies the page after `resumeFrom` of the hand-over `handOverId` into the share's catalog. */
  copyPage: (page: { handOverId: string; resumeFrom: string }) => CopiedPage;
}

/** What the thread does for one kind of hand-over, and what it closes when done. */
export interface HandOverThreadWork<API> {
  api: API;
  close: () => void;
}

/** A thread's API: methods, each called by name with what it answers. */
type ThreadMethods<API> = { [Method in keyof API]: (...args: never[]) => unknown };

/** The hand-over thread, and how to stop it. */
export interface HandOverThread<API extends ThreadMethods<API>> {
  calls: WorkerClient<API>;
  close: () => Promise<void>;
}

/** Starts the hand-over thread, built beside main's own entry file. */
export function startHandOverThread(data: ToHostThreadData): HandOverThread<ToHostThreadAPI>;
export function startHandOverThread(data: ToShareThreadData): HandOverThread<ToShareThreadAPI>;
export function startHandOverThread<API extends ThreadMethods<API>>(
  data: HandOverThreadData,
): HandOverThread<API> {
  const worker = new Worker(path.join(import.meta.dirname, 'hand-over-thread.js'), {
    workerData: data,
  });
  const calls = new WorkerClient<API>((request) => {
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
