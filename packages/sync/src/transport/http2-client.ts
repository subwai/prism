import { fingerprintCertificate, verifyPinnedCertificate } from '#auth';
import { parseProtocolMessage } from '#protocol';
import { closeWhenSilent } from '#transport/close-when-silent';
import { readNdjsonStream } from '#transport/framing';
import {
  createTimeoutSignal,
  openHttp2ClientStream,
  parseHttpErrorMessage,
} from '#transport/http2-client-stream';
import { DEFAULT_MAX_JSON_RESPONSE_BYTES, readBoundedStreamBuffer } from '#transport/http2-helpers';
import {
  type EventStreamOptions,
  type JsonRequestOptions,
  type JsonResponse,
  type StreamRequestOptions,
  type SyncStreamResponse,
  type SyncTransportClient,
  SyncTransportError,
} from '#transport/types';
import { type ClientHttp2Session, connect as connectHttp2 } from 'node:http2';
import type { TLSSocket } from 'node:tls';

const DEFAULT_CONNECT_TIMEOUT_MS = 10_000;
const DEFAULT_CLOSE_TIMEOUT_MS = 1500;

export type Http2ClientAuthMode =
  | { expectedHostFingerprint: string; kind: 'pinned' }
  | { kind: 'pairing' };

export interface Http2SyncClientOptions {
  /** Client TLS keypair for mTLS; required after pairing and used during pairing too. */
  clientIdentity?: {
    certificatePem: string;
    privateKeyPem: string;
  };
  connectTimeoutMs?: number;
  mode: Http2ClientAuthMode;
  /** Origin such as `https://127.0.0.1:8443`. */
  origin: string;
  signal?: AbortSignal;
}

function verifyConnectedPeer(
  session: ClientHttp2Session,
  mode: Http2ClientAuthMode,
): { fingerprint: string; kind: 'ok' } | { kind: 'error'; message: string } {
  const socket = session.socket as TLSSocket | undefined;
  const peerCert =
    socket && typeof socket.getPeerX509Certificate === 'function'
      ? socket.getPeerX509Certificate()
      : undefined;

  switch (mode.kind) {
    case 'pinned': {
      const verification = verifyPinnedCertificate(peerCert, mode.expectedHostFingerprint);
      return verification.kind === 'matched'
        ? { fingerprint: verification.fingerprint, kind: 'ok' }
        : { kind: 'error', message: verification.reason };
    }
    case 'pairing': {
      if (!peerCert) {
        return { kind: 'error', message: 'Host presented no TLS certificate.' };
      }
      return { fingerprint: fingerprintCertificate(peerCert), kind: 'ok' };
    }
    // No default
  }
}

/**
 * Multiplexed HTTP/2 + mTLS client over `node:http2` with pinned-public-key verification that
 * ignores certificate expiry dates.
 */
export class Http2SyncClient implements SyncTransportClient {
  readonly peerFingerprint: string;
  private readonly session: ClientHttp2Session;
  private closed = false;

  private constructor(session: ClientHttp2Session, peerFingerprint: string) {
    this.session = session;
    this.peerFingerprint = peerFingerprint;
    session.on('error', () => {
      // Individual streams receive close/error notifications; suppress uncaught session errors.
    });
    closeWhenSilent(session);
  }

  /** Connects to a Prism Host over HTTP/2 and verifies its pinned public key before returning. */
  static connect(options: Http2SyncClientOptions): Promise<Http2SyncClient> {
    if (options.signal?.aborted) {
      return Promise.reject(
        new SyncTransportError('aborted', 'Connection aborted before connect.'),
      );
    }

    const session = connectHttp2(options.origin, {
      cert: options.clientIdentity?.certificatePem,
      key: options.clientIdentity?.privateKeyPem,
      // Self-signed certs and expired certs with valid pinned keys must complete the TLS
      // handshake so we can check the peer's SPKI fingerprint right here on `'connect'`.
      rejectUnauthorized: false,
    });

    const timeoutMs = options.connectTimeoutMs ?? DEFAULT_CONNECT_TIMEOUT_MS;

    return new Promise<Http2SyncClient>((resolve, reject) => {
      let settled = false;
      const timer = setTimeout(() => {
        fail(new SyncTransportError('timeout', `Timed out connecting after ${timeoutMs}ms.`));
      }, timeoutMs);
      timer.unref();

      function cleanup(): void {
        clearTimeout(timer);
        options.signal?.removeEventListener('abort', onAbort);
        session.off('connect', onConnect);
        session.off('error', onError);
        session.off('close', onClose);
      }

      function fail(error: Error): void {
        if (settled) {
          return;
        }
        settled = true;
        cleanup();
        session.destroy();
        reject(error);
      }

      function onAbort(): void {
        fail(new SyncTransportError('aborted', 'Connection aborted.'));
      }

      function onError(error: Error): void {
        fail(new SyncTransportError('connection-closed', error.message));
      }

      function onClose(): void {
        fail(new SyncTransportError('connection-closed', 'Connection closed before handshake.'));
      }

      function onConnect(): void {
        if (settled) {
          return;
        }
        const checked = verifyConnectedPeer(session, options.mode);
        if (checked.kind !== 'ok') {
          fail(new SyncTransportError('pin-mismatch', checked.message));
          return;
        }
        settled = true;
        cleanup();
        resolve(new Http2SyncClient(session, checked.fingerprint));
      }

      options.signal?.addEventListener('abort', onAbort, { once: true });
      session.once('connect', onConnect);
      session.once('error', onError);
      session.once('close', onClose);
    });
  }

  openStream(options: StreamRequestOptions): Promise<SyncStreamResponse> {
    if (this.closed || this.session.destroyed || this.session.closed) {
      return Promise.reject(
        new SyncTransportError('connection-closed', 'HTTP/2 session is closed.'),
      );
    }
    if (options.signal?.aborted) {
      return Promise.reject(new SyncTransportError('aborted', 'Request aborted before send.'));
    }
    return openHttp2ClientStream(this.session, options);
  }

  async requestJson<TResponse>(
    options: JsonRequestOptions<TResponse>,
  ): Promise<JsonResponse<TResponse>> {
    const encodedBody =
      options.body === undefined ? undefined : Buffer.from(JSON.stringify(options.body), 'utf8');
    const headers: Record<string, string> = { accept: 'application/json', ...options.headers };
    if (encodedBody !== undefined) {
      headers['content-type'] = 'application/json; charset=utf-8';
      headers['content-length'] = String(encodedBody.byteLength);
    }

    const timeout = createTimeoutSignal(options.signal, options.timeoutMs);

    try {
      const response = await this.openStream({
        body: encodedBody,
        headers,
        method: options.method,
        path: options.path,
        signal: timeout.signal,
      });

      const maxBytes = options.maxResponseBytes ?? DEFAULT_MAX_JSON_RESPONSE_BYTES;
      const text = (
        await readBoundedStreamBuffer(response.body, maxBytes, timeout.signal)
      ).toString('utf8');

      if (response.status >= 400) {
        const code =
          response.status === 401 || response.status === 403 ? 'unauthorized' : 'http-error';
        throw new SyncTransportError(code, parseHttpErrorMessage(response.status, text), {
          status: response.status,
        });
      }

      let parsed: unknown;
      try {
        parsed = text.length === 0 ? undefined : JSON.parse(text);
      } catch {
        throw new SyncTransportError('protocol-error', 'Host returned invalid JSON.');
      }

      const body = options.schema
        ? parseProtocolMessage(options.schema, parsed)
        : (parsed as TResponse);
      return { body, headers: response.headers, status: response.status };
    } catch (error) {
      if (timeout.isTimedOut()) {
        throw new SyncTransportError('timeout', `Request timed out after ${options.timeoutMs}ms.`);
      }
      throw error;
    } finally {
      timeout.cleanup?.();
    }
  }

  async subscribeEvents<TEvent>(
    options: EventStreamOptions<TEvent>,
  ): Promise<AsyncIterable<TEvent>> {
    const response = await this.openStream({
      headers: { accept: 'application/x-ndjson', ...options.headers },
      method: 'GET',
      path: options.path,
      signal: options.signal,
      timeoutMs: options.timeoutMs,
    });

    if (response.status !== 200) {
      response.close();
      const code =
        response.status === 401 || response.status === 403 ? 'unauthorized' : 'http-error';
      throw new SyncTransportError(code, `Event stream rejected with HTTP ${response.status}.`, {
        status: response.status,
      });
    }

    const generator = readNdjsonStream<TEvent>(response.body, {
      schema: options.schema,
      signal: options.signal,
    });

    return {
      async *[Symbol.asyncIterator]() {
        try {
          yield* generator;
        } finally {
          response.close();
        }
      },
    };
  }

  close(): Promise<void> {
    if (this.closed) {
      return Promise.resolve();
    }
    this.closed = true;
    if (this.session.destroyed || this.session.closed) {
      return Promise.resolve();
    }
    return new Promise<void>((resolve) => {
      const timer = setTimeout(() => {
        this.session.destroy();
        resolve();
      }, DEFAULT_CLOSE_TIMEOUT_MS);
      timer.unref();
      this.session.close(() => {
        clearTimeout(timer);
        resolve();
      });
    });
  }
}
