import { type ControlRequestOptions, requestControlJson } from '#control/control-request';
import type { SetLibraryRootResponse } from '@prism/host-ipc';
import {
  controlDeviceNamePath,
  controlDeviceRevokePath,
  controlDeviceRolePath,
  type ControlFileInfo,
  type ControlHostRoleResponse,
  type ControlPairingWindow,
  type ControlResetOwnershipResponse,
  type ControlSettingsUpdateResponse,
  type ControlShutdownResponse,
  HOST_CONTROL_PATHS,
  type HostControlStatus,
  type HostLogEntry,
  type MakeMirrorAtHostRequest,
  type MirrorStatus,
  type PersistedHostSettings,
  readControlFile,
} from '@prism/host-service/control';
import type {
  DeviceRole,
  HostFolderBrowseResponse,
  NoteDecisionRequest,
  NotesForOwnerResponse,
  PairedDevice,
} from '@prism/sync';

export { HostControlApiError } from '#control/control-errors';
export { ControlEventStream } from '#control/control-event-stream';

const DEFAULT_REQUEST_TIMEOUT_MS = 5000;
/** For a new role, which has the host close its library and open it again. */
const CHANGE_ROLE_TIMEOUT_MS = 30_000;
/** For what has the host connect to its primary, which may be far away or not answer. */
const REACH_PRIMARY_TIMEOUT_MS = 60_000;
/** For a new library folder, which a primary first checks for every file of the library. */
const CHANGE_FOLDER_TIMEOUT_MS = 30 * 60_000;

/** Options for creating a loopback `HostControlClient`. */
export interface HostControlClientOptions {
  /** Per-request timeout in milliseconds (default 5 s). */
  requestTimeoutMs?: number;
}

/**
 * Authenticated HTTP/1.1 client for Prism Host's loopback control API (`127.0.0.1`).
 * Never uses system proxies and always sends the bearer token read from `control.json`.
 */
export class HostControlClient {
  readonly connection: ControlFileInfo;
  readonly #requestTimeoutMs: number;

  constructor(connection: ControlFileInfo, options: HostControlClientOptions = {}) {
    this.connection = connection;
    this.#requestTimeoutMs = options.requestTimeoutMs ?? DEFAULT_REQUEST_TIMEOUT_MS;
  }

  /** Reads `<dataDir>/control.json` and returns a client if valid, else `null`. */
  static fromDataDir(
    dataDir: string,
    options: HostControlClientOptions = {},
  ): HostControlClient | null {
    const info = readControlFile(dataDir);
    return info ? new HostControlClient(info, options) : null;
  }

  getStatus(signal?: AbortSignal): Promise<HostControlStatus> {
    return this.#requestJson<HostControlStatus>({
      method: 'GET',
      path: HOST_CONTROL_PATHS.status,
      signal,
    });
  }

  async getLogs(signal?: AbortSignal): Promise<HostLogEntry[]> {
    const response = await this.#requestJson<{ entries: HostLogEntry[] }>({
      method: 'GET',
      path: HOST_CONTROL_PATHS.logs,
      signal,
    });
    return response.entries;
  }

  openPairingWindow(input: { role: DeviceRole; ttlMs?: number }): Promise<ControlPairingWindow> {
    return this.#requestJson<ControlPairingWindow>({
      body: input,
      method: 'POST',
      path: HOST_CONTROL_PATHS.pairingWindow,
    });
  }

  closePairingWindow(): Promise<{ closed: boolean }> {
    return this.#requestJson<{ closed: boolean }>({
      method: 'DELETE',
      path: HOST_CONTROL_PATHS.pairingWindow,
    });
  }

  renameDevice(input: { deviceId: string; name: string }): Promise<{ device: PairedDevice }> {
    return this.#requestJson<{ device: PairedDevice }>({
      body: { name: input.name },
      method: 'PUT',
      path: controlDeviceNamePath(input.deviceId),
    });
  }

  updateDeviceRole(input: {
    deviceId: string;
    role: DeviceRole;
  }): Promise<{ device: PairedDevice }> {
    return this.#requestJson<{ device: PairedDevice }>({
      body: { role: input.role },
      method: 'PUT',
      path: controlDeviceRolePath(input.deviceId),
    });
  }

  revokeDevice(deviceId: string): Promise<{ device: PairedDevice }> {
    return this.#requestJson<{ device: PairedDevice }>({
      method: 'POST',
      path: controlDeviceRevokePath(deviceId),
    });
  }

  resetOwnership(input?: { ttlMs?: number }): Promise<ControlResetOwnershipResponse> {
    return this.#requestJson<ControlResetOwnershipResponse>({
      body: input ?? {},
      method: 'POST',
      path: HOST_CONTROL_PATHS.resetOwnership,
    });
  }

  browseFolders(folderPath: string | null): Promise<HostFolderBrowseResponse> {
    return this.#requestJson<HostFolderBrowseResponse>({
      body: { path: folderPath },
      method: 'POST',
      path: HOST_CONTROL_PATHS.foldersBrowse,
    });
  }

  setLibraryRoot(folderPath: string): Promise<SetLibraryRootResponse> {
    return this.#requestJson<SetLibraryRootResponse>({
      body: { path: folderPath },
      method: 'PUT',
      path: HOST_CONTROL_PATHS.libraryRoot,
      timeoutMs: CHANGE_FOLDER_TIMEOUT_MS,
    });
  }

  makeMirror(wanted: MakeMirrorAtHostRequest): Promise<ControlHostRoleResponse> {
    return this.#requestJson<ControlHostRoleResponse>({
      body: wanted,
      method: 'POST',
      path: HOST_CONTROL_PATHS.libraryMirror,
      timeoutMs: REACH_PRIMARY_TIMEOUT_MS,
    });
  }

  async changePrimaryAddress(primaryOrigin: string): Promise<void> {
    await this.#requestJson({
      body: { primaryOrigin },
      method: 'PUT',
      path: HOST_CONTROL_PATHS.libraryMirrorPrimaryAddress,
      timeoutMs: REACH_PRIMARY_TIMEOUT_MS,
    });
  }

  makePrimary(): Promise<ControlHostRoleResponse> {
    return this.#requestJson<ControlHostRoleResponse>({
      method: 'POST',
      path: HOST_CONTROL_PATHS.libraryPrimary,
      timeoutMs: CHANGE_ROLE_TIMEOUT_MS,
    });
  }

  getMirrorStatus(): Promise<MirrorStatus> {
    return this.#requestJson<MirrorStatus>({
      method: 'GET',
      path: HOST_CONTROL_PATHS.libraryMirror,
    });
  }

  async approveMassChange(throughSequence: number): Promise<void> {
    await this.#requestJson({
      body: { throughSequence },
      method: 'POST',
      path: HOST_CONTROL_PATHS.libraryMirrorApproval,
    });
  }

  getNotesForOwner(): Promise<NotesForOwnerResponse> {
    return this.#requestJson<NotesForOwnerResponse>({
      method: 'GET',
      path: HOST_CONTROL_PATHS.notesForOwner,
    });
  }

  async decideNote(decision: NoteDecisionRequest): Promise<void> {
    await this.#requestJson({
      body: decision,
      method: 'POST',
      path: HOST_CONTROL_PATHS.notesDecision,
    });
  }

  updateSettings(patch: PersistedHostSettings): Promise<ControlSettingsUpdateResponse> {
    return this.#requestJson<ControlSettingsUpdateResponse>({
      body: patch,
      method: 'PUT',
      path: HOST_CONTROL_PATHS.settings,
    });
  }

  clearThumbnails(): Promise<{ cleared: true }> {
    return this.#requestJson<{ cleared: true }>({
      method: 'DELETE',
      path: HOST_CONTROL_PATHS.thumbnails,
    });
  }

  requestShutdown(): Promise<ControlShutdownResponse> {
    return this.#requestJson<ControlShutdownResponse>({
      method: 'POST',
      path: HOST_CONTROL_PATHS.shutdown,
    });
  }

  #requestJson<ResponseBody>(options: ControlRequestOptions): Promise<ResponseBody> {
    return requestControlJson<ResponseBody>(this.connection, {
      ...options,
      timeoutMs: options.timeoutMs ?? this.#requestTimeoutMs,
    });
  }
}
