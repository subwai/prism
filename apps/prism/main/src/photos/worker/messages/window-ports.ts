import { answerWindowCall } from '#photos/worker/messages/window-calls';
import type { Activity, debug, PhotoWorkerAPI, WorkerEvent } from '@prism/shared';

/** A window's port, as Electron gives it. */
interface WindowPort {
  on: ((event: 'message', listener: (event: { data: unknown }) => void) => unknown) &
    ((event: 'close', listener: () => void) => unknown);
  postMessage: (message: unknown) => void;
  start: () => void;
}

/** What a window connects to. */
interface ConnectedLibrary {
  /** Answers the window's calls; see `answerWindowCall`. */
  backend: PhotoWorkerAPI;
  /** What is under way now, which the window shows until the next change. */
  activity: Activity;
}

/**
 * The windows a library worker serves. Each window's page calls the worker over a port of its own,
 * without the main process, and every window is sent every event.
 */
export class WindowPorts {
  readonly #ports = new Set<WindowPort>();
  readonly #logViews: ReturnType<typeof debug>;

  /** `logViews` logs each new version of a view the windows are sent. */
  constructor(logViews: ReturnType<typeof debug>) {
    this.#logViews = logViews;
  }

  /** Sends every window an event it did not ask for; see `WorkerEvent`. */
  send(event: WorkerEvent): void {
    for (const view of event.kind === 'update' ? event.update.views : []) {
      const loading = view.loading ? ', loading' : '';
      this.#logViews(
        '%s at version %d: %d entries%s',
        view.viewId,
        view.version,
        view.count,
        loading,
      );
    }
    for (const port of this.#ports) {
      port.postMessage(event);
    }
  }

  /** Starts answering the window behind `port`, and sending it events until it closes. */
  connect(port: WindowPort, { activity, backend }: ConnectedLibrary): void {
    this.#ports.add(port);
    // A window is only sent changes, so it is sent what is under way when it connects.
    port.postMessage({ activity, kind: 'activity' } satisfies WorkerEvent);
    port.on('message', async ({ data }) => {
      const response = await answerWindowCall(backend, data);
      if (response) {
        port.postMessage(response);
      }
    });
    port.on('close', () => this.#ports.delete(port));
    port.start();
  }
}
