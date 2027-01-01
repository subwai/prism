import { waitForWorkerStart } from '#photos/main/worker-start';
import type { HostMainMessage, OpenedRoot, WorkerMessage } from '#photos/messages';
import type { RenderAcceleration } from '@prism/media';
import { type debug, Listeners, WorkerClient } from '@prism/shared';
import { MessageChannelMain, type MessagePortMain, type UtilityProcess } from 'electron';

/** What starts a library worker's client. */
export interface LibraryWorkerOptions {
  /** The worker's process, just started. */
  child: UtilityProcess;
  /** Why calls fail once the worker has stopped, to show as it is. */
  closedMessage: string;
  log: ReturnType<typeof debug>;
  /** Called if the worker upgrades its catalog before it opens the library. */
  upgrading: () => void;
}

/**
 * Main's side of the worker process that serves one open library: it calls the worker's methods,
 * hands windows a port to it, and stops it. Replacing or closing the library stops the worker. Each
 * kind of worker has its own subclass, which starts the process and handles its other messages.
 */
export class LibraryWorkerClient<
  API extends { [Method in keyof API]: (...args: never[]) => unknown },
> {
  /** The library, once the worker has it open. */
  readonly folder: Promise<OpenedRoot>;
  private readonly child: UtilityProcess;
  private readonly client: WorkerClient<API>;
  private readonly closedMessage: string;
  private readonly renamedListeners = new Listeners<{ from: string; to: string }>();
  private readonly stoppedListeners = new Listeners();
  private stopped = false;

  constructor({ child, closedMessage, log, upgrading }: LibraryWorkerOptions) {
    this.child = child;
    this.closedMessage = closedMessage;
    this.client = new WorkerClient<API>((request) => this.send({ kind: 'call', request }), log);
    child.on('message', (message: WorkerMessage) => this.receive(message));
    child.once('exit', () => this.stop());
    this.folder = waitForWorkerStart(child, upgrading);
    this.folder.catch(() => this.stop());
  }

  /** Calls one of the worker's methods, once the library is open. */
  async call<Method extends keyof API & string>(
    method: Method,
    ...args: Parameters<API[Method]>
  ): Promise<Awaited<ReturnType<API[Method]>>> {
    await this.folder;
    return this.client.call(method, ...args);
  }

  /**
   * A port the window calls the worker on directly, sparing the main process every folder read and
   * thumbnail. It closes when the worker stops.
   */
  async connect(): Promise<MessagePortMain> {
    await this.folder;
    const { port1, port2 } = new MessageChannelMain();
    this.child.postMessage({ kind: 'connect' } satisfies HostMainMessage, [port1]);
    return port2;
  }

  /** Sends the worker whether the user paused background work, once the library is open. */
  pauseBackgroundWork(paused: boolean): void {
    this.folder.then(
      () => this.send({ kind: 'pauseBackgroundWork', paused }),
      () => null,
    );
  }

  /**
   * Sends the worker what runs the edits of the photos it renders. It is sent at once rather than when
   * the library is open, so it gets there before the worker renders its first photo.
   */
  setRenderAcceleration(acceleration: RenderAcceleration): void {
    this.send({ acceleration, kind: 'setRenderAcceleration' });
  }

  stop(): void {
    if (!this.stopped) {
      this.stopped = true;
      this.child.kill();
      this.client.close(this.closedMessage);
      this.stoppedListeners.tell();
    }
  }

  /** Runs `listener` once the worker stops or exits (at once if it has already stopped). */
  onStop(listener: () => void): () => void {
    if (this.stopped) {
      listener();
      return () => {
        // Already stopped.
      };
    }
    return this.stoppedListeners.add(listener);
  }

  /** Hears that a folder was renamed inside Prism so hidden-folder paths stay in sync. */
  onFolderRenamed(listener: (rename: { from: string; to: string }) => void): () => void {
    return this.renamedListeners.add(listener);
  }

  /** Sends the worker `message`, unless it has stopped. */
  protected send(message: HostMainMessage): void {
    if (!this.stopped) {
      this.child.postMessage(message);
    }
  }

  /** Handles what every library worker sends; a subclass handles its own kinds first. */
  protected receive(message: WorkerMessage): void {
    if (message.kind === 'folderRenamed') {
      this.renamedListeners.tell({ from: message.from, to: message.to });
      return;
    }
    // `waitForWorkerStart` handles the messages of starting up.
    if (message.kind === 'value' || message.kind === 'error') {
      this.client.receive(message);
    }
  }
}
