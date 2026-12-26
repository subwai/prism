import { errorMessage } from '#errors';
import type { WorkerRequest } from '#mechanisms/worker-client';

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
  /** Called once if the worker fails or exits before `close()` is called. */
  onUnexpectedExit: (reason: string) => void;
  /** Grace period before `close()` terminates a non-exiting worker (default 10 s). */
  closeTimeoutMs?: number;
}

/** Wraps a Node `Worker` so crashes and early exits fail pending calls instead of hanging. */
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

  // Always listen for `'error'` so a worker crash never throws unhandled in the parent; Node
  // emits `'error'` before `'exit'`, so recording the message first keeps the real cause.
  worker.on('error', (error) => {
    noteExitReason(`The worker thread failed: ${errorMessage(error)}`);
  });
  worker.on('message', onMessage);

  const terminate = async () => {
    try {
      await worker.terminate();
    } catch {
      // Worker may already be stopping.
    }
  };

  const closeGracefully = async () => {
    try {
      worker.postMessage({ kind: 'close' });
    } catch {
      await Promise.race([exited, terminate()]);
      return;
    }
    let timer: ReturnType<typeof setTimeout> | undefined;
    try {
      await Promise.race([
        exited,
        new Promise<void>((resolve) => {
          timer = setTimeout(() => {
            terminate().then(resolve);
          }, closeTimeoutMs);
          timer.unref();
        }),
      ]);
    } finally {
      clearTimeout(timer);
    }
  };

  return {
    close() {
      isClosing = true;
      return hasExited ? exited : (closingPromise ??= closeGracefully());
    },
    post(request) {
      if (hasExited || isClosing || exitReason !== null) {
        throw new Error(exitReason ?? 'The worker thread is closed.');
      }
      worker.postMessage({ kind: 'call', request });
    },
  };
}
