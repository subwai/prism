import { removeControlFile, writeControlFile } from '#control/control-file';
import type { ControlRouteContext } from '#control/control-route-context';
import { handleControlRequest } from '#control/control-routes';
import { sendControlError } from '#control/http-io';
import { debug, errorMessage } from '@prism/shared';
import { randomBytes, timingSafeEqual } from 'node:crypto';
import { createServer, type IncomingMessage, type Server, type ServerResponse } from 'node:http';
import type { Socket } from 'node:net';

const log = debug('host:control');

/** Security invariant: the local control API must NEVER bind to `0.0.0.0` or `::`. */
const CONTROL_BIND_HOST = '127.0.0.1';
const BEARER_PREFIX = 'Bearer ';
const TOKEN_BYTE_LENGTH = 32;

/** Options for starting a loopback `HostControlServer`. */
export interface HostControlServerOptions {
  /** Live control route handlers backed by `PrismHost`. */
  context: ControlRouteContext;
  /** Directory where `control.json` is written atomically on start and removed on close. */
  controlDir: string;
  /** Host startup timestamp recorded in `control.json`. */
  startedAtMs: number;
}

function isBearerTokenAuthorized(req: IncomingMessage, expectedTokenBytes: Buffer): boolean {
  const header = req.headers.authorization;
  if (typeof header !== 'string' || !header.startsWith(BEARER_PREFIX)) {
    return false;
  }
  const providedBytes = Buffer.from(header.slice(BEARER_PREFIX.length), 'utf8');
  if (providedBytes.byteLength !== expectedTokenBytes.byteLength) {
    return false;
  }
  return timingSafeEqual(providedBytes, expectedTokenBytes);
}

/**
 * Local-only HTTP/1.1 control server bound strictly to `127.0.0.1:0` and protected by a random
 * 256-bit bearer token stored in `<controlDir>/control.json` (mode `0o600`).
 */
export class HostControlServer {
  readonly host = CONTROL_BIND_HOST;
  readonly port: number;
  readonly token: string;

  readonly #context: ControlRouteContext;
  readonly #controlDir: string;
  readonly #server: Server;
  readonly #sockets = new Set<Socket>();
  #closed = false;

  private constructor(params: {
    context: ControlRouteContext;
    controlDir: string;
    port: number;
    server: Server;
    sockets: Set<Socket>;
    token: string;
  }) {
    this.#context = params.context;
    this.#controlDir = params.controlDir;
    this.port = params.port;
    this.#server = params.server;
    this.#sockets = params.sockets;
    this.token = params.token;
  }

  /** Starts the loopback control server on `127.0.0.1:0` and writes `<controlDir>/control.json`. */
  static async start(options: HostControlServerOptions): Promise<HostControlServer> {
    const token = randomBytes(TOKEN_BYTE_LENGTH).toString('hex');
    const tokenBytes = Buffer.from(token, 'utf8');
    const sockets = new Set<Socket>();

    const server = createServer((req: IncomingMessage, res: ServerResponse) => {
      if (!isBearerTokenAuthorized(req, tokenBytes)) {
        sendControlError(res, 401, 'Unauthorized.');
        return;
      }
      handleControlRequest(options.context, req, res).catch((error: unknown) => {
        log('control request failed: %s', errorMessage(error));
        if (!res.headersSent) {
          sendControlError(res, 500, 'Internal control server error.');
        } else if (!res.writableEnded) {
          res.end();
        }
      });
    });

    server.on('connection', (socket) => {
      sockets.add(socket);
      socket.once('close', () => {
        sockets.delete(socket);
      });
    });

    const port = await new Promise<number>((resolve, reject) => {
      const onError = (error: Error): void => {
        reject(error);
      };
      server.once('error', onError);
      server.listen(0, CONTROL_BIND_HOST, () => {
        server.off('error', onError);
        const address = server.address();
        if (!address || typeof address === 'string') {
          reject(new Error('Control server did not bind to a loopback TCP port.'));
          return;
        }
        resolve(address.port);
      });
    });

    try {
      writeControlFile(options.controlDir, {
        pid: process.pid,
        port,
        startedAtMs: options.startedAtMs,
        token,
      });
    } catch (error) {
      await new Promise<void>((resolve) => {
        server.close(() => {
          resolve();
        });
      });
      throw error;
    }

    return new HostControlServer({
      context: options.context,
      controlDir: options.controlDir,
      port,
      server,
      sockets,
      token,
    });
  }

  /** Removes `control.json`, closes all active NDJSON streams, and stops the HTTP server. */
  async close(): Promise<void> {
    if (this.#closed) {
      return;
    }
    this.#closed = true;
    removeControlFile(this.#controlDir);
    this.#context.controlEvents.close();

    for (const socket of this.#sockets) {
      socket.destroy();
    }
    this.#sockets.clear();

    await new Promise<void>((resolve) => {
      this.#server.close(() => {
        resolve();
      });
    });
  }
}
