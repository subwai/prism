import { photosAPI } from '#data/library-worker/library-api';
import { LibraryWorker } from '#data/library-worker/library-worker';
import {
  type PhotoRoot,
  type PhotosMainAPI,
  type PhotoWorkerAPI,
  serve,
  type WorkerEvent,
  type WorkerRequest,
} from '@prism/shared';
import { expect, onTestFinished, test, vi } from 'vitest';

/**
 * A library's worker on the far end of a port, answering `getFolderState` with the library's
 * name. Returns the port the page is handed, and `send` to send the page an event.
 */
function fakeWorker(name: string) {
  const { port1: page, port2: worker } = new MessageChannel();
  const api: Partial<PhotoWorkerAPI> = {
    getFolderState: () => Promise.resolve({ error: name, missing: false, read: true }),
  };
  worker.addEventListener('message', async (event: MessageEvent<WorkerRequest>) => {
    // eslint-disable-next-line unicorn/require-post-message-target-origin -- A port has no origin.
    worker.postMessage(await serve(api, event.data));
  });
  worker.start();
  onTestFinished(() => worker.close());
  return {
    port: page,
    // eslint-disable-next-line unicorn/require-post-message-target-origin -- A port has no origin.
    send: (event: WorkerEvent) => worker.postMessage(event),
  };
}

/** What the library's worker answers `getFolderState('.')` with: the name of the fake's library. */
async function libraryName(worker: LibraryWorker) {
  return (await worker.call('getFolderState', '.')).error;
}

test('calls the worker of the library opened last', async () => {
  const worker = new LibraryWorker();
  await expect(libraryName(worker)).rejects.toThrow('Select a folder first.');
  worker.connect('first', fakeWorker('first').port);
  await expect(libraryName(worker)).resolves.toBe('first');
  // A second library, or the same one opened again, comes with a new session and a new port.
  worker.connect('second', fakeWorker('second').port);
  await expect(libraryName(worker)).resolves.toBe('second');
});

test('takes each library session’s port only once', async () => {
  const worker = new LibraryWorker();
  worker.connect('session', fakeWorker('real').port);
  worker.connect('session', fakeWorker('posted again').port);
  await expect(libraryName(worker)).resolves.toBe('real');
  // Nor does a session that was replaced come back.
  worker.connect('later', fakeWorker('later').port);
  worker.connect('session', fakeWorker('replayed').port);
  await expect(libraryName(worker)).resolves.toBe('later');
});

test('fails the calls still waiting once the library closes', async () => {
  const worker = new LibraryWorker();
  // A worker that never answers.
  const { port1: port } = new MessageChannel();
  worker.connect('session', port);
  const call = worker.call('getFolderState', '.');
  worker.close();
  await expect(call).rejects.toThrow('Folder session closed.');
  await expect(libraryName(worker)).rejects.toThrow('Select a folder first.');
});

test('passes on what the worker sends unasked, and keeps what it is busy with', async () => {
  const worker = new LibraryWorker();
  const { port, send } = fakeWorker('library');
  worker.connect('session', port);
  const staleReceived = Promise.withResolvers<string[]>();
  worker.staleEntries.add((entryIds) => staleReceived.resolve(entryIds));
  const activity = { kind: 'idle' } as never;
  const activityReceived = Promise.withResolvers<unknown>();
  const stopActivity = worker.onActivity((received) => activityReceived.resolve(received));
  send({ entryIds: ['photo.jpg'], kind: 'stale' });
  send({ activity, kind: 'activity' });
  await expect(staleReceived.promise).resolves.toEqual(['photo.jpg']);
  await expect(activityReceived.promise).resolves.toEqual(activity);
  stopActivity();
  const lateListener = vi.fn();
  worker.onActivity(lateListener);
  expect(lateListener).toHaveBeenCalledWith(activity);
});

test('opening a library waits for the port to its worker, which the preload posts on its way', async () => {
  const worker = new LibraryWorker();
  const root: PhotoRoot = { id: '.', location: 'local', name: 'Pictures', session: 'session' };
  const main = { openFolder: () => Promise.resolve(root) } as Partial<PhotosMainAPI>;
  const opened = vi.fn();
  const opening = photosAPI(main as PhotosMainAPI, worker).openFolder();
  opening.then(opened, () => null);
  // Flush microtasks so `main.openFolder()` has settled and the call is parked waiting on the port.
  await Promise.resolve();
  await Promise.resolve();
  expect(opened).not.toHaveBeenCalled();
  worker.connect('session', fakeWorker('library').port);
  await expect(opening).resolves.toEqual(root);
  await expect(libraryName(worker)).resolves.toBe('library');
});
