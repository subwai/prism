import type {
  HostPhotoBackend,
  HostWorkerConfig,
  OriginalPlace,
  PinnedCopy,
} from '#photos/host-config';
import { waitForWorkerStart } from '#photos/main/worker-start';
import type { HostMainMessage, OpenedRoot, WorkerMessage } from '#photos/messages';
import {
  type AddFilesResult,
  debug,
  type HostRole,
  type PhotoBackend,
  WorkerClient,
} from '@prism/shared';
import { MessageChannelMain, type MessagePortMain, utilityProcess } from 'electron';
import path from 'node:path';

const CLOSED = 'Host library session closed.';
const logCalls = debug('main:host-calls');

/**
 * Owns one `host-worker` utility process for a library served by a paired Prism Host. Mirrors
 * `PhotoBackendClient` so `sessions.ts` and renderer windows use the exact same `MessagePort`
 * protocol as direct local/SMB folders, plus `locateOriginal` for `media:` streaming.
 */
export class HostBackendClient {
  private readonly child;
  private readonly client: WorkerClient<HostPhotoBackend>;
  readonly folder: Promise<OpenedRoot>;
  private stopped = false;

  constructor(
    config: HostWorkerConfig,
    events: { upgrading: () => void; hostRoleSeen: (hostRole: HostRole) => void },
  ) {
    this.child = utilityProcess.fork(path.join(import.meta.dirname, 'host-worker.js'), [], {
      serviceName: 'Prism Host library',
    });
    this.client = new WorkerClient<HostPhotoBackend>((request) => {
      // eslint-disable-next-line unicorn/require-post-message-target-origin -- Electron IPC has no targetOrigin.
      this.child.postMessage({ kind: 'call', request } satisfies HostMainMessage);
    }, logCalls);
    this.child.on('message', (message: WorkerMessage) => {
      switch (message.kind) {
        case 'value':
        case 'error': {
          this.client.receive(message);
          break;
        }
        case 'hostRole': {
          events.hostRoleSeen(message.hostRole);
          break;
        }
        default: {
          // Startup (`upgrading` / `ready`) is handled by `waitForWorkerStart`.
          break;
        }
      }
    });
    this.child.once('exit', () => this.stop());
    this.folder = waitForWorkerStart(this.child, events.upgrading);
    this.folder.catch(() => this.stop());
    // eslint-disable-next-line unicorn/require-post-message-target-origin -- Electron IPC has no targetOrigin.
    this.child.postMessage({ config, kind: 'init' } satisfies HostMainMessage);
  }

  async call<Method extends keyof PhotoBackend>(
    method: Method,
    ...args: Parameters<PhotoBackend[Method]>
  ): Promise<Awaited<ReturnType<PhotoBackend[Method]>>> {
    await this.folder;
    return this.client.call(method, ...args);
  }

  /** Which host to read the original `entryId` from, for `media:` requests. */
  async locateOriginal(entryId: string): Promise<OriginalPlace | null> {
    await this.folder;
    return this.client.call('locateOriginal', entryId);
  }

  /** The copy this Mac keeps of the original `entryId`, if its folder is pinned; see `PinnedCopy`. */
  async pinnedCopy(entryId: string): Promise<PinnedCopy | null> {
    await this.folder;
    return this.client.call('pinnedCopy', entryId);
  }

  /** Adds files on this computer to the folder `folderId`, through the library's outbox. */
  async addFiles(folderId: string, sourcePaths: string[]): Promise<AddFilesResult> {
    await this.folder;
    return this.client.call('addFiles', folderId, sourcePaths);
  }

  /** Hands the window a direct `MessagePortMain` speaking `PhotoWorkerAPI` to `host-worker`. */
  async connect(): Promise<MessagePortMain> {
    await this.folder;
    const { port1, port2 } = new MessageChannelMain();
    this.child.postMessage({ kind: 'connect' } satisfies HostMainMessage, [port1]);
    return port2;
  }

  /** Pauses or resumes background catch-up work once the host worker has started. */
  pauseBackgroundWork(paused: boolean): void {
    this.folder.then(
      () => {
        if (!this.stopped) {
          // eslint-disable-next-line unicorn/require-post-message-target-origin -- Electron IPC has no targetOrigin.
          this.child.postMessage({ kind: 'pauseBackgroundWork', paused } satisfies HostMainMessage);
        }
      },
      () => null,
    );
  }

  stop(): void {
    if (!this.stopped) {
      this.stopped = true;
      this.child.kill();
      this.client.close(CLOSED);
    }
  }
}
