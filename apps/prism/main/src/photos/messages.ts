import type { HostAddressUpdate, HostWorkerConfig } from '#photos/host-config';
import type { RenderAcceleration } from '@prism/media';
import type {
  PhotoRoot,
  StillImageRequest,
  StillImageResponse,
  WorkerRequest,
  WorkerResponse,
} from '@prism/shared';
import type { EditingRoles } from '@prism/sync';

/** The folder as the worker reads it; the main process names the session. */
export type OpenedRoot = Omit<PhotoRoot, 'session'>;

/**
 * What a library worker sends the main process:
 * - `upgrading`: as it starts, that it is upgrading the catalog;
 * - `ready`: that its folder is open;
 * - `stillImageRequest`: a still image of a video it asks for;
 * - `roles`: from a host worker, the roles its host said it and this computer have, so main
 *   remembers them for the next time the library opens;
 * - `hostOffline`: from a host worker, whether its host is currently unreachable, so main runs
 *   mDNS discovery while it is offline and stops once it reconnects;
 * - `detailsForgotten`: a forget of every photo's details is done. It reached every library's
 *   photos, so the other windows refresh;
 * - `value` and `error`: its answers to the main process's calls.
 */
export type WorkerMessage =
  | { kind: 'upgrading' }
  | { kind: 'ready'; folder: OpenedRoot }
  | { kind: 'detailsForgotten' }
  | { kind: 'folderRenamed'; from: string; to: string }
  | { kind: 'roles'; roles: EditingRoles }
  | { kind: 'hostOffline'; offline: boolean }
  | StillImageRequest
  | WorkerResponse;

/**
 * What the main process sends a library worker:
 * - `call`: a call of one of the worker's methods;
 * - `stillImageResponse`: the still image the worker asked for;
 * - `connect`: a window's port, which comes with the message;
 * - `pauseBackgroundWork`: whether the user paused background work;
 * - `setRenderAcceleration`: what runs the edits of the photos the worker renders.
 */
export type MainMessage =
  | { kind: 'call'; request: WorkerRequest }
  | StillImageResponse
  | { kind: 'connect' }
  | { kind: 'pauseBackgroundWork'; paused: boolean }
  | { acceleration: RenderAcceleration; kind: 'setRenderAcceleration' };

/**
 * What the main process sends `host-worker`: `init` once on startup with the host's connection and
 * catalog paths, `updateHostAddresses` whenever mDNS or the user updates a host's address or port,
 * and the same `MainMessage` calls and window port handoffs.
 */
export type HostMainMessage =
  | { config: HostWorkerConfig; kind: 'init' }
  | { hosts: HostAddressUpdate[]; kind: 'updateHostAddresses' }
  | MainMessage;
