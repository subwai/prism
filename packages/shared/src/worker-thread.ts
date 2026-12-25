import { errorMessage } from '#errors';
import type { WorkerRequest } from '#mechanisms/worker-client';

// How long a worker thread has to finish its in-flight work and exit after a `{ kind: 'close' }`
// message before we terminate it, so `close()` can never hang forever.
const DEFAULT_CLOSE_TIMEOUT_MS = 10_000;

/** A message sent to a worker thread: a method call, or an instruction to shut down. */
export type WorkerThreadMessage = { kind: 'call'; request: WorkerRequest } | { kind: 'close' };

/** The subset of Node's `Worker` that a thread channel uses; tests can pass a fake. */
export interface ThreadWorker {
  on: {
    (event: 'message', listener: (message: unknown) => void): unknown;
    (event: 'error', listener: (error: Error) => void): unknown;
  };
  once: (event: 'exit', listener: (exitCode: number) => void) => unknown;
  postMessage: (message: WorkerThreadMessage) => void;
  terminate: () => Promise<number>;
}

/** A channel to a worker thread that tracks its lifetime so calls and `close()` never hang. */
export interface WorkerChannel {
  /** Sends `request` to the worker; throws if the worker has stopped or is closing. */
  post: (request: WorkerRequest) => void;
  /** Asks the worker to close and waits for it to exit; returns at once if it already has. */
  close: () => Promise<void>;
}

/** Options for wrapping a Node worker thread in a `WorkerChannel`. */
export interface WorkerChannelOptions {
  /** Called with each message the worker posts back. */
  onMessage: (message: unknown) => void;
  /**
   * Called once if the worker fails or exits before `close()` is called, so pending calls on a
   * `WorkerClient` can fail at once instead of hanging forever.
   */
  onUnexpectedExit: (reason: string) => void;
  /**
   * How long `close()` waits for a graceful exit after posting `{ kind: 'close' }` before
   * terminating the worker. Defaults to 10 seconds.
   */
  closeTimeoutMs?: number;
}

/**
 * Wraps a Node `Worker` so unexpected crashes and early exits fail pending calls instead of
 * crashing the parent process or hanging `close()`.
 */
export function openWorkerChannel(
  worker: ThreadWorker,
  { closeTimeoutMs = DEFAULT_CLOSE_TIMEOUT_MS, onMessage, onUnexpectedExit }: WorkerChannelOptions,
): WorkerChannel {
  let hasExited = false;
  let isClosing = false;
  let exitReason: string | null = null;
  let closingPromise: Promise<void> | null = null;

  const noteExitReason = (reason: string) => {
    if (exitReason !== null) {
      return;
    }
    exitReason = reason;
    if (!isClosing) {
      onUnexpectedExit(reason);
    }
  };

  const exited = new Promise<void>((resolve) => {
    worker.once('exit', (code) => {
      hasExited = true;
      noteExitReason(
        code === 0
          ? 'The worker thread exited unexpectedly.'
          : `The worker thread exited with code ${code}.`,
      );
      resolve();
    });
  });

  // Always attach an `'error'` listener so a worker crash never becomes an uncaught `'error'`
  // event in the parent process. Node emits `'exit'` after `'error'`, so recording the error
  // message first keeps the real cause for pending calls.
  worker.on('error', (error) => {
    noteExitReason(`The worker thread failed: ${errorMessage(error)}`);
  });

  worker.on('message', onMessage);

  const forceStop = async (): Promise<void> => {
    try {
      await worker.terminate();
    } catch {
      // The worker may already be stopping; `exited` or this catch lets `close()` finish.
    }
  };

  const closeGracefully = async (): Promise<void> => {
    try {
      worker.postMessage({ kind: 'close' });
    } catch {
      // If posting `{ kind: 'close' }` fails, the worker cannot shut down on its own; terminate
      // it so `close()` settles instead of hanging.
      await Promise.race([exited, forceStop()]);
      return;
    }
    let timer: ReturnType<typeof setTimeout> | undefined;
    try {
      await Promise.race([
        exited,
        new Promise<void>((resolve) => {
          timer = setTimeout(() => {
            forceStop().then(resolve);
          }, closeTimeoutMs);
          timer.unref();
        }),
      ]);
    } finally {
      if (timer !== undefined) {
        clearTimeout(timer);
      }
    }
  };

  return {
    close() {
      isClosing = true;
      if (hasExited) {
        return exited;
      }
      closingPromise ??= closeGracefully();
      return closingPromise;
    },

    post(request) {
      if (hasExited || isClosing || exitReason !== null) {
        throw new Error(exitReason ?? 'The worker thread is closed.');
      }
      worker.postMessage({ kind: 'call', request });
    },
  };
}
