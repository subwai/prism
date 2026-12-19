import {
  type Activity,
  debug,
  type LibraryUpdate,
  Listeners,
  type PhotoWorkerAPI,
  type ThumbnailUpdate,
  type TrashProgress,
  WorkerClient,
  type WorkerEvent,
  type WorkerResponse,
} from '@prism/shared';

const NO_FOLDER = 'Select a folder first.';
const CLOSED = 'Folder session closed.';
const callLog = debug('renderer:calls');

/**
 * The open library's worker, which the page calls straight over a message port. Each opening of
 * a library is a session of its own, with its own port, which replaces the last one's. The
 * worker also sends, without being asked, what the listeners here pass on.
 */
export class LibraryWorker {
  #client: WorkerClient<PhotoWorkerAPI> | null = null;
  #port: MessagePort | null = null;
  /** The library sessions whose port the page took, so it takes each session's only once. */
  readonly #sessions = new Set<string>();
  readonly #connections = new Listeners<string>();
  /**
   * What the worker last reported it is busy with. It reports again only when that changes, so
   * a new listener is given this at once.
   */
  #activity: Activity | null = null;
  readonly updates = new Listeners<LibraryUpdate>();
  readonly staleEntries = new Listeners<string[]>();
  readonly thumbnails = new Listeners<ThumbnailUpdate>();
  readonly trashProgress = new Listeners<TrashProgress>();
  readonly #activityListeners = new Listeners<Activity>();

  /** Calls the open library's worker. Fails if no library is open. */
  call<Method extends keyof PhotoWorkerAPI>(
    method: Method,
    ...args: Parameters<PhotoWorkerAPI[Method]>
  ): Promise<Awaited<ReturnType<PhotoWorkerAPI[Method]>>> {
    return this.#client ? this.#client.call(method, ...args) : Promise.reject(new Error(NO_FOLDER));
  }

  /**
   * Starts calling the worker of the library session `session` over `port`, in place of the
   * last library's. A second port for a session already connected is closed and ignored.
   */
  connect(session: string, port: MessagePort): void {
    if (this.#sessions.has(session)) {
      port.close();
      return;
    }
    this.#sessions.add(session);
    this.close();
    const client = new WorkerClient<PhotoWorkerAPI>(
      (request) => port.postMessage(request),
      callLog,
    );
    port.addEventListener('message', (event: MessageEvent<WorkerResponse | WorkerEvent>) =>
      this.#receive(client, event.data),
    );
    // The worker stopped, as the library closed or another replaced it.
    port.addEventListener('close', () => client.close(CLOSED));
    port.start();
    this.#client = client;
    this.#port = port;
    this.#connections.tell(session);
  }

  /** Resolves once the worker of the library session `session` is connected. */
  connected(session: string): Promise<void> {
    if (this.#sessions.has(session)) {
      return Promise.resolve();
    }
    return new Promise<void>((resolve) => {
      const stopListening = this.#connections.add((connected) => {
        if (connected === session) {
          stopListening();
          resolve();
        }
      });
    });
  }

  /** Stops calling the worker, failing the calls still waiting. */
  close(): void {
    this.#client?.close(CLOSED);
    this.#port?.close();
    this.#client = null;
    this.#port = null;
    this.#activity = null;
  }

  /**
   * Subscribes to what the worker is busy with. The listener hears the latest state at once, then
   * each change. Returns the unsubscribe function.
   */
  onActivity(listener: (activity: Activity) => void): () => void {
    if (this.#activity) {
      listener(this.#activity);
    }
    return this.#activityListeners.add(listener);
  }

  #receive(client: WorkerClient<PhotoWorkerAPI>, message: WorkerResponse | WorkerEvent) {
    switch (message.kind) {
      case 'update': {
        this.updates.tell(message.update);
        break;
      }
      case 'stale': {
        this.staleEntries.tell(message.entryIds);
        break;
      }
      case 'thumbnail': {
        this.thumbnails.tell(message.thumbnail);
        break;
      }
      case 'trashProgress': {
        this.trashProgress.tell(message.progress);
        break;
      }
      case 'activity': {
        this.#activity = message.activity;
        this.#activityListeners.tell(message.activity);
        break;
      }
      // The rest are responses to calls.
      default: {
        client.receive(message);
      }
    }
  }
}
