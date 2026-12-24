import type {
  HostPhotoBackend,
  HostWorkerConfig,
  OriginalPlace,
  PinnedCopy,
} from '#photos/host-config';
import { LibraryWorkerClient } from '#photos/main/library-worker-client';
import type { WorkerMessage } from '#photos/messages';
import { type AddFilesResult, debug } from '@prism/shared';
import type { EditingRoles } from '@prism/sync';
import { utilityProcess } from 'electron';
import path from 'node:path';

const logCalls = debug('main:host-calls');

/** The client of the host worker, which opens one library a paired Prism Host serves. */
export class HostBackendClient extends LibraryWorkerClient<HostPhotoBackend> {
  private readonly rolesHeard: (roles: EditingRoles) => void;

  constructor(
    config: HostWorkerConfig,
    events: { upgrading: () => void; rolesHeard: (roles: EditingRoles) => void },
  ) {
    super({
      child: utilityProcess.fork(path.join(import.meta.dirname, 'host-worker.js'), [], {
        serviceName: 'Prism Host library',
      }),
      closedMessage: 'Host library session closed.',
      log: logCalls,
      upgrading: events.upgrading,
    });
    this.rolesHeard = events.rolesHeard;
    this.send({ config, kind: 'init' });
  }

  /** Which host to read the original `entryId` from, for `media:` requests. */
  locateOriginal(entryId: string): Promise<OriginalPlace | null> {
    return this.call('locateOriginal', entryId);
  }

  /** The copy this Mac keeps of the original `entryId`, if its folder is pinned; see `PinnedCopy`. */
  pinnedCopy(entryId: string): Promise<PinnedCopy | null> {
    return this.call('pinnedCopy', entryId);
  }

  /** Adds files on this computer to the folder `folderId`, through the library's outbox. */
  addFiles(folderId: string, sourcePaths: string[]): Promise<AddFilesResult> {
    return this.call('addFiles', folderId, sourcePaths);
  }

  protected override receive(message: WorkerMessage): void {
    if (message.kind === 'roles') {
      this.rolesHeard(message.roles);
    } else {
      super.receive(message);
    }
  }
}
