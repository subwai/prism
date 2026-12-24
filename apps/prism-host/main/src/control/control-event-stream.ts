import { CONTROL_HOST } from '#control/control-request';
import {
  type ControlFileInfo,
  HOST_CONTROL_PATHS,
  type HostControlEvent,
} from '@prism/host-service/control';
import { errorMessage } from '@prism/shared';
import { type ClientRequest, request as httpRequest } from 'node:http';

const DEFAULT_INITIAL_RETRY_DELAY_MS = 500;
const DEFAULT_MAX_RETRY_DELAY_MS = 10_000;

/** Options for streaming live NDJSON control events with automatic exponential backoff reconnect. */
export interface ControlEventStreamOptions {
  /** Reads the current `control.json` before each connection attempt. */
  getConnection: () => ControlFileInfo | null;
  /** Initial reconnect delay in milliseconds after a disconnect (default 500 ms). */
  initialRetryDelayMs?: number;
  /** Maximum reconnect delay in milliseconds (default 10 s). */
  maxRetryDelayMs?: number;
  /** Called once the HTTP 200 NDJSON stream opens. */
  onConnected?: (connection: ControlFileInfo) => void;
  /** Called when the stream closes or fails to connect before scheduling a retry. */
  onDisconnected?: (reason: string) => void;
  /** Called for every parsed `HostControlEvent` line. */
  onEvent: (event: HostControlEvent) => void;
}

/**
 * Long-lived NDJSON client for `GET /control/events` with gentle exponential backoff on disconnect.
 * Re-reads `control.json` on every reconnect so host restarts on a new ephemeral port attach cleanly.
 */
export class ControlEventStream {
  readonly #getConnection: () => ControlFileInfo | null;
  readonly #initialRetryDelayMs: number;
  readonly #maxRetryDelayMs: number;
  readonly #onConnected: ((connection: ControlFileInfo) => void) | undefined;
  readonly #onDisconnected: ((reason: string) => void) | undefined;
  readonly #onEvent: (event: HostControlEvent) => void;

  #activeRequest: ClientRequest | null = null;
  #retryDelayMs: number;
  #retryTimer: ReturnType<typeof setTimeout> | null = null;
  #running = false;

  constructor(options: ControlEventStreamOptions) {
    this.#getConnection = options.getConnection;
    this.#initialRetryDelayMs = options.initialRetryDelayMs ?? DEFAULT_INITIAL_RETRY_DELAY_MS;
    this.#maxRetryDelayMs = options.maxRetryDelayMs ?? DEFAULT_MAX_RETRY_DELAY_MS;
    this.#onConnected = options.onConnected;
    this.#onDisconnected = options.onDisconnected;
    this.#onEvent = options.onEvent;
    this.#retryDelayMs = this.#initialRetryDelayMs;
  }

  start(): void {
    if (this.#running) {
      return;
    }
    this.#running = true;
    this.#retryDelayMs = this.#initialRetryDelayMs;
    this.#connect();
  }

  stop(): void {
    this.#running = false;
    this.#clearRetryTimer();
    const request = this.#activeRequest;
    this.#activeRequest = null;
    request?.destroy();
  }

  #connect(): void {
    if (!this.#running) {
      return;
    }
    const connection = this.#getConnection();
    if (!connection) {
      this.#handleDisconnect('Waiting for Prism Host control file.');
      return;
    }

    let settled = false;
    let req: ClientRequest | null = null;
    const disconnectOnce = (reason: string): void => {
      if (settled) {
        return;
      }
      settled = true;
      if (req !== null && this.#activeRequest === req) {
        this.#activeRequest = null;
      }
      this.#handleDisconnect(reason);
    };

    req = httpRequest(
      {
        headers: { authorization: `Bearer ${connection.token}` },
        host: CONTROL_HOST,
        method: 'GET',
        path: HOST_CONTROL_PATHS.events,
        port: connection.port,
      },
      (res) => {
        if (res.statusCode !== 200) {
          res.resume();
          disconnectOnce(`Control event stream returned HTTP ${res.statusCode ?? 0}.`);
          return;
        }
        this.#retryDelayMs = this.#initialRetryDelayMs;
        this.#onConnected?.(connection);

        let buffer = '';
        res.setEncoding('utf8');
        res.on('data', (chunk: string) => {
          buffer += chunk;
          const lines = buffer.split('\n');
          buffer = lines.pop() ?? '';
          for (const line of lines) {
            const trimmed = line.trim();
            if (trimmed.length === 0) {
              continue;
            }
            try {
              this.#onEvent(JSON.parse(trimmed) as HostControlEvent);
            } catch {
              // Ignore malformed NDJSON lines rather than tearing down the live stream.
            }
          }
        });
        res.on('end', () => {
          disconnectOnce('Control event stream ended.');
        });
        res.on('close', () => {
          disconnectOnce('Control event stream closed.');
        });
        res.on('error', (error) => {
          disconnectOnce(errorMessage(error));
        });
      },
    );

    req.on('error', (error) => {
      disconnectOnce(errorMessage(error));
    });
    this.#activeRequest = req;
    req.end();
  }

  #handleDisconnect(reason: string): void {
    if (!this.#running) {
      return;
    }
    this.#onDisconnected?.(reason);
    const delayMs = this.#retryDelayMs;
    this.#retryDelayMs = Math.min(this.#maxRetryDelayMs, this.#retryDelayMs * 2);
    this.#clearRetryTimer();
    this.#retryTimer = setTimeout(() => {
      this.#retryTimer = null;
      this.#connect();
    }, delayMs);
    this.#retryTimer.unref();
  }

  #clearRetryTimer(): void {
    if (this.#retryTimer !== null) {
      clearTimeout(this.#retryTimer);
      this.#retryTimer = null;
    }
  }
}
