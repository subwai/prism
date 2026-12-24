import type { HostLogBuffer } from '#control/log-buffer';
import type { HostControlEvent, HostControlStatus } from '#control/types';
import { startHeartbeats } from '#start-heartbeats';
import { SpacedCall } from '@prism/shared';
import type { IncomingMessage, ServerResponse } from 'node:http';

/** Default throttle interval for high-frequency status/activity pushes on `/control/events`. */
const DEFAULT_STATUS_THROTTLE_MS = 250;

/** Options for creating a `ControlEventBroadcaster`. */
export interface ControlEventBroadcasterOptions {
  /** Builds a fast, non-blocking status snapshot for streaming updates. */
  getStatus: () => HostControlStatus;
  /** Heartbeat interval in ms (`0` disables heartbeats; default 30 s). */
  heartbeatIntervalMs?: number;
  /** Live log ring buffer whose new entries are streamed as `{ kind: 'log', entry }`. */
  logBuffer: HostLogBuffer;
  /** Injectable wall clock for tests. */
  nowMs?: () => number;
  /** Minimum interval between throttled status pushes (default 250 ms). */
  statusThrottleMs?: number;
}

/**
 * Streams live NDJSON status snapshots, log entries, and periodic heartbeats to connected local
 * `/control/events` clients, tearing down timers and closed sockets immediately.
 */
export class ControlEventBroadcaster {
  readonly #getStatus: () => HostControlStatus;
  readonly #sendStatus: SpacedCall;
  readonly #stopHeartbeats: () => void;
  readonly #clients = new Set<ServerResponse>();
  readonly #unsubscribeLogs: () => void;
  #closed = false;

  constructor(options: ControlEventBroadcasterOptions) {
    this.#getStatus = options.getStatus;
    this.#sendStatus = new SpacedCall(
      () => this.#broadcast({ kind: 'status', status: this.#getStatus() }),
      options.statusThrottleMs ?? DEFAULT_STATUS_THROTTLE_MS,
    );
    const { heartbeatIntervalMs, nowMs = Date.now } = options;
    this.#stopHeartbeats = startHeartbeats(
      () => this.#broadcast({ kind: 'heartbeat', timeMs: nowMs() }),
      heartbeatIntervalMs,
    );
    this.#unsubscribeLogs = options.logBuffer.subscribe((entry) => {
      if (!this.#closed && this.#clients.size > 0) {
        this.#broadcast({ entry, kind: 'log' });
      }
    });
  }

  /** Number of currently connected `/control/events` NDJSON clients. */
  get clientCount(): number {
    return this.#clients.size;
  }

  /** Opens an NDJSON stream on `res`, pushes the initial status snapshot, and registers cleanup. */
  attach(req: IncomingMessage, res: ServerResponse, initialStatus: HostControlStatus): void {
    if (this.#closed) {
      res.statusCode = 503;
      res.end();
      return;
    }

    res.writeHead(200, {
      'cache-control': 'no-store',
      connection: 'keep-alive',
      'content-type': 'application/x-ndjson; charset=utf-8',
    });
    res.flushHeaders();

    this.#clients.add(res);

    const cleanup = (): void => {
      this.#removeClient(res);
    };
    req.once('close', cleanup);
    res.once('close', cleanup);
    res.once('error', cleanup);

    this.#writeEvent(res, { kind: 'status', status: initialStatus });
  }

  /**
   * Notifies connected clients of a status change. Pass `immediate: true` for discrete state
   * transitions (pairing, devices, settings); omit it for high-frequency activity updates so rapid
   * ticks coalesce within `statusThrottleMs`.
   */
  notifyStatusChanged(options: { immediate?: boolean } = {}): void {
    if (this.#closed || this.#clients.size === 0) {
      return;
    }
    if (options.immediate) {
      this.#sendStatus.callNow();
    } else {
      this.#sendStatus.request();
    }
  }

  /** Stops all timers, unsubscribes from logs, and ends every open event stream cleanly. */
  close(): void {
    if (this.#closed) {
      return;
    }
    this.#closed = true;
    this.#unsubscribeLogs();
    this.#stopHeartbeats();
    this.#sendStatus.cancel();

    const clients = [...this.#clients];
    this.#clients.clear();
    for (const client of clients) {
      if (!client.writableEnded && !client.destroyed) {
        client.end();
      }
    }
  }

  #broadcast(event: HostControlEvent): void {
    const payload = `${JSON.stringify(event)}\n`;
    for (const client of this.#clients) {
      this.#writePayload(client, payload);
    }
  }

  #writeEvent(client: ServerResponse, event: HostControlEvent): void {
    this.#writePayload(client, `${JSON.stringify(event)}\n`);
  }

  #writePayload(client: ServerResponse, payload: string): void {
    if (client.destroyed || client.writableEnded) {
      this.#removeClient(client);
      return;
    }
    try {
      client.write(payload);
    } catch {
      this.#removeClient(client);
    }
  }

  #removeClient(client: ServerResponse): void {
    if (!this.#clients.delete(client)) {
      return;
    }
    if (this.#clients.size === 0) {
      this.#sendStatus.cancel();
    }
  }
}
