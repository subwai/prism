import { HostControlApiError } from '#control-errors';
import type { SetLibraryRootResponse } from '@prism/host-ipc';
import {
  controlDeviceNamePath,
  controlDeviceRevokePath,
  controlDeviceRolePath,
  type ControlFileInfo,
  type ControlMakePrimaryResponse,
  type ControlPairingWindow,
  type ControlResetOwnershipResponse,
  type ControlSettingsUpdateResponse,
  type ControlShutdownResponse,
  HOST_CONTROL_PATHS,
  type HostControlStatus,
  type HostLogEntry,
  type MirrorStatus,
  type PersistedHostSettings,
  readControlFile,
} from '@prism/host-service/control';
import { errorMessage } from '@prism/shared';
import type {
  DeviceRole,
  HostFolderBrowseResponse,
  NoteDecisionRequest,
  NotesForOwnerResponse,
  PairedDevice,
} from '@prism/sync';
import { request as httpRequest } from 'node:http';

export { HostControlApiError } from '#control-errors';
export { ControlEventStream } from '#control-event-stream';

const CONTROL_HOST = '127.0.0.1';
const DEFAULT_REQUEST_TIMEOUT_MS = 5000;
/** For a new role, which has the host close its library and open it again. */
const CHANGE_ROLE_TIMEOUT_MS = 30_000;

/** Options for creating a loopback `HostControlClient`. */
export interface HostControlClientOptions {
  /** Per-request timeout in milliseconds (default 5 s). */
  requestTimeoutMs?: number;
}

interface LoopbackRequestOptions {
  body?: unknown;
  method: 'DELETE' | 'GET' | 'POST' | 'PUT';
  path: string;
  signal?: AbortSignal;
  /** How long this request may take, if longer than most. */
  timeoutMs?: number;
}

function parseErrorBody(rawBody: string, status: number): string {
  try {
    const parsed = JSON.parse(rawBody) as { error?: unknown };
    if (typeof parsed.error === 'string' && parsed.error.trim().length > 0) {
      return parsed.error;
    }
  } catch {
    // Non-JSON response body; fall back to HTTP status text.
  }
  return `Control API request failed with HTTP ${status}.`;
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
    });
  }

  makePrimary(): Promise<ControlMakePrimaryResponse> {
    return this.#requestJson<ControlMakePrimaryResponse>({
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

  #requestJson<ResponseBody>(options: LoopbackRequestOptions): Promise<ResponseBody> {
    return new Promise((resolve, reject) => {
      const payload = options.body === undefined ? undefined : JSON.stringify(options.body);
      const headers: Record<string, number | string> = {
        authorization: `Bearer ${this.connection.token}`,
      };
      if (payload !== undefined) {
        headers['content-length'] = Buffer.byteLength(payload);
        headers['content-type'] = 'application/json; charset=utf-8';
      }

      const req = httpRequest(
        {
          headers,
          host: CONTROL_HOST,
          method: options.method,
          path: options.path,
          port: this.connection.port,
          signal: options.signal,
          timeout: options.timeoutMs ?? this.#requestTimeoutMs,
        },
        (res) => {
          const chunks: Buffer[] = [];
          res.on('data', (chunk: Buffer) => {
            chunks.push(chunk);
          });
          res.on('end', () => {
            const rawBody = Buffer.concat(chunks).toString('utf8');
            const status = res.statusCode ?? 0;
            if (status < 200 || status >= 300) {
              reject(new HostControlApiError(status, parseErrorBody(rawBody, status)));
              return;
            }
            try {
              resolve(JSON.parse(rawBody) as ResponseBody);
            } catch (error) {
              reject(new Error(`Invalid JSON from control API: ${errorMessage(error)}`));
            }
          });
        },
      );

      req.on('timeout', () => {
        req.destroy(new Error('Control API request timed out.'));
      });
      req.on('error', (error) => {
        reject(error);
      });

      if (payload !== undefined) {
        req.write(payload);
      }
      req.end();
    });
  }
}
