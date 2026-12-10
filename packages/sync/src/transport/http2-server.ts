import {
  createHttp2ServerResponse,
  normalizeHttp2Headers,
  readBoundedJsonRequest,
  readSessionPeerFingerprint,
} from '#transport/http2-helpers';
import {
  type SyncAuthorizer,
  type SyncRequestHandler,
  type SyncServerRequest,
  SyncTransportError,
  type SyncTransportServer,
} from '#transport/types';
import { errorMessage } from '@prism/shared';
import {
  createSecureServer,
  type Http2SecureServer,
  type IncomingHttpHeaders,
  type ServerHttp2Session,
  type ServerHttp2Stream,
} from 'node:http2';
import type { AddressInfo } from 'node:net';

const DEFAULT_SHUTDOWN_TIMEOUT_MS = 2000;

export interface Http2SyncServerOptions {
  /** Authorizes each incoming request using the client's verified TLS SPKI fingerprint. */
  authorize: SyncAuthorizer;
  handler: SyncRequestHandler;
  host?: string;
  identity: {
    certificatePem: string;
    privateKeyPem: string;
  };
  port?: number;
  shutdownTimeoutMs?: number;
}

async function handleIncomingStream(
  stream: ServerHttp2Stream,
  rawHeaders: IncomingHttpHeaders,
  options: Http2SyncServerOptions,
): Promise<void> {
  const abortController = new AbortController();
  const markAborted = (): void => {
    if (!abortController.signal.aborted) {
      abortController.abort();
    }
  };
  stream.on('error', markAborted);
  stream.once('aborted', markAborted);
  stream.once('close', markAborted);

  const response = createHttp2ServerResponse(stream);
  const method = String(rawHeaders[':method'] ?? 'GET');
  const rawPath = String(rawHeaders[':path'] ?? '/');
  const parsedUrl = new URL(rawPath, 'https://prism.local');
  const peerFingerprint = readSessionPeerFingerprint(stream.session);

  try {
    const allowed = await options.authorize({
      method,
      path: parsedUrl.pathname,
      peerFingerprint,
    });
    if (!allowed) {
      const status = peerFingerprint === null ? 401 : 403;
      response.sendError(
        status,
        peerFingerprint === null ? 'Client certificate required.' : 'Device is not authorized.',
      );
      return;
    }

    const request: SyncServerRequest = {
      headers: normalizeHttp2Headers(rawHeaders),
      method,
      path: parsedUrl.pathname,
      peerFingerprint,
      query: parsedUrl.searchParams,
      readJson: (schema, maxBytes) => readBoundedJsonRequest(stream, schema, maxBytes),
      signal: abortController.signal,
      stream,
    };
    await options.handler(request, response);
  } catch (error) {
    if (!stream.destroyed && !stream.closed && !stream.headersSent) {
      const status = error instanceof SyncTransportError && error.status ? error.status : 500;
      response.sendError(status, errorMessage(error));
    }
  }
}

/**
 * HTTP/2 + mTLS sync server over `node:http2`. Owns the listening server and active HTTP/2
 * sessions so shutdown closes cleanly without leaking sockets.
 */
export class Http2SyncServer implements SyncTransportServer {
  readonly address: { host: string; port: number };
  private readonly server: Http2SecureServer;
  private readonly sessions = new Set<ServerHttp2Session>();
  private readonly shutdownTimeoutMs: number;
  private closed = false;

  private constructor(
    server: Http2SecureServer,
    address: { host: string; port: number },
    options: Http2SyncServerOptions,
  ) {
    this.server = server;
    this.address = address;
    this.shutdownTimeoutMs = options.shutdownTimeoutMs ?? DEFAULT_SHUTDOWN_TIMEOUT_MS;

    server.on('session', (session) => {
      this.sessions.add(session);
      session.on('error', () => {
        // Peer resets or TLS drops are expected on remote links; clean up the session.
      });
      session.once('close', () => {
        this.sessions.delete(session);
      });
    });

    server.on('stream', (stream, rawHeaders) => {
      handleIncomingStream(stream, rawHeaders, options).catch(() => {
        // Errors are already converted to HTTP error responses inside `handleIncomingStream`.
      });
    });
  }

  /** Starts an HTTP/2 TLS server with mutual TLS enabled and pinned-key verification. */
  static listen(options: Http2SyncServerOptions): Promise<Http2SyncServer> {
    const server = createSecureServer({
      cert: options.identity.certificatePem,
      key: options.identity.privateKeyPem,
      // Request a client certificate on every TLS handshake, but skip CA and expiry checks so
      // authorization pins public keys directly and allows pairing routes before pinning.
      rejectUnauthorized: false,
      requestCert: true,
    });

    const host = options.host ?? '127.0.0.1';
    const port = options.port ?? 0;

    return new Promise<Http2SyncServer>((resolve, reject) => {
      const onError = (error: Error): void => {
        reject(error);
      };
      server.once('error', onError);
      server.listen(port, host, () => {
        server.off('error', onError);
        const bound = server.address() as AddressInfo;
        resolve(new Http2SyncServer(server, { host: bound.address, port: bound.port }, options));
      });
    });
  }

  async close(): Promise<void> {
    if (this.closed) {
      return;
    }
    this.closed = true;

    const sessionClosures = [...this.sessions].map(
      (session) =>
        new Promise<void>((resolve) => {
          if (session.destroyed || session.closed) {
            resolve();
            return;
          }
          const timer = setTimeout(() => {
            session.destroy();
            resolve();
          }, this.shutdownTimeoutMs);
          timer.unref();
          session.close(() => {
            clearTimeout(timer);
            resolve();
          });
        }),
    );

    const serverClosure = new Promise<void>((resolve) => {
      this.server.close(() => {
        resolve();
      });
    });

    await Promise.all([serverClosure, ...sessionClosures]);
  }
}
