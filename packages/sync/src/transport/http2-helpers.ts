import { fingerprintCertificate } from '#auth';
import { parseProtocolMessage } from '#protocol';
import type { SyncHeaders } from '#protocol/headers';
import { encodeNdjsonLine } from '#transport/framing';
import { type SyncEventSink, type SyncServerResponse, SyncTransportError } from '#transport/types';
import {
  type ClientHttp2Stream,
  constants as http2Constants,
  type Http2Session,
  type IncomingHttpHeaders,
  type ServerHttp2Stream,
} from 'node:http2';
import type { Readable } from 'node:stream';
import type { TLSSocket } from 'node:tls';
import type { GenericSchema } from 'valibot';

const DEFAULT_MAX_JSON_REQUEST_BYTES = 4 * 1024 * 1024;
export const DEFAULT_MAX_JSON_RESPONSE_BYTES = 16 * 1024 * 1024;

/** Strips HTTP/2 pseudo-headers (`:method`, `:status`, ...) into plain response/request headers. */
export function normalizeHttp2Headers(headers: IncomingHttpHeaders): SyncHeaders {
  const result: Record<string, string | readonly string[] | undefined> = {};
  for (const [key, value] of Object.entries(headers)) {
    if (!key.startsWith(':')) {
      result[key] = value;
    }
  }
  return result;
}

/** Extracts the peer's SPKI fingerprint from a TLS-backed HTTP/2 session, ignoring cert expiry. */
export function readSessionPeerFingerprint(session: Http2Session | undefined): string | null {
  if (!session || session.destroyed) {
    return null;
  }
  const socket = session.socket as TLSSocket | undefined;
  if (!socket || typeof socket.getPeerX509Certificate !== 'function') {
    return null;
  }
  const peerCert = socket.getPeerX509Certificate();
  return peerCert ? fingerprintCertificate(peerCert) : null;
}

/** Cancels a single HTTP/2 client stream without closing its shared HTTP/2 session. */
export function cancelClientStream(stream: ClientHttp2Stream): void {
  if (!stream.destroyed && !stream.closed) {
    stream.close(http2Constants.NGHTTP2_CANCEL);
  }
}

/** Reads a stream up to `maxBytes` into one buffer, aborting early on oversize or cancellation. */
export async function readBoundedStreamBuffer(
  stream: Readable,
  maxBytes: number,
  signal?: AbortSignal,
): Promise<Buffer> {
  const chunks: Buffer[] = [];
  let total = 0;
  for await (const rawChunk of stream) {
    if (signal?.aborted) {
      throw new SyncTransportError('aborted', 'Stream aborted while reading.');
    }
    const chunk = Buffer.isBuffer(rawChunk) ? rawChunk : Buffer.from(rawChunk as Uint8Array);
    total += chunk.length;
    if (total > maxBytes) {
      throw new SyncTransportError('protocol-error', 'Stream body exceeded size limit.');
    }
    chunks.push(chunk);
  }
  if (signal?.aborted) {
    throw new SyncTransportError('aborted', 'Stream aborted while reading.');
  }
  return Buffer.concat(chunks);
}

/** Reads and parses a bounded JSON body from an incoming HTTP/2 request stream. */
export async function readBoundedJsonRequest<TBody>(
  stream: ServerHttp2Stream,
  schema?: GenericSchema<unknown, TBody>,
  maxBytes: number = DEFAULT_MAX_JSON_REQUEST_BYTES,
): Promise<TBody> {
  const buffer = await readBoundedStreamBuffer(stream, maxBytes);
  let parsed: unknown;
  try {
    parsed = JSON.parse(buffer.toString('utf8'));
  } catch {
    throw new SyncTransportError('protocol-error', 'Request body is not valid JSON.');
  }
  return schema ? parseProtocolMessage(schema, parsed) : (parsed as TBody);
}

/** Wraps an incoming `ServerHttp2Stream` in the transport-agnostic `SyncServerResponse` API. */
export function createHttp2ServerResponse(stream: ServerHttp2Stream): SyncServerResponse {
  const sendJson = (
    status: number,
    body: unknown,
    headers: Readonly<Record<string, string>> = {},
  ): void => {
    if (stream.destroyed || stream.closed) {
      return;
    }
    const payload = Buffer.from(JSON.stringify(body), 'utf8');
    stream.respond({
      ...headers,
      ':status': status,
      'content-length': String(payload.byteLength),
      'content-type': 'application/json; charset=utf-8',
    });
    stream.end(payload);
  };

  const sendError = (status: number, message: string): void => {
    sendJson(status, { error: message });
  };

  const sendStream = (
    status: number,
    readable: Readable,
    headers: Readonly<Record<string, string>> = {},
  ): Promise<void> =>
    new Promise<void>((resolve, reject) => {
      if (stream.destroyed || stream.closed) {
        readable.destroy();
        resolve();
        return;
      }

      let settled = false;
      const finish = (error?: Error): void => {
        if (settled) {
          return;
        }
        settled = true;
        if (error) {
          reject(error);
        } else {
          resolve();
        }
      };

      const abortReadable = (): void => {
        if (!readable.destroyed) {
          readable.destroy();
        }
        finish();
      };

      stream.once('close', abortReadable);
      stream.once('aborted', abortReadable);
      stream.once('error', abortReadable);
      readable.once('error', (error) => {
        if (!stream.destroyed && !stream.closed) {
          stream.close(http2Constants.NGHTTP2_INTERNAL_ERROR);
        }
        finish(error);
      });
      stream.once('finish', () => {
        finish();
      });

      stream.respond({ ...headers, ':status': status });
      readable.pipe(stream);
    });

  const openEventStream = (headers: Readonly<Record<string, string>> = {}): SyncEventSink => {
    let resolveClosed: (() => void) | undefined;
    const closedPromise = new Promise<void>((resolve) => {
      resolveClosed = resolve;
    });
    const markClosed = (): void => {
      resolveClosed?.();
    };
    stream.once('close', markClosed);
    stream.once('aborted', markClosed);
    stream.once('error', markClosed);

    if (!stream.destroyed && !stream.closed) {
      stream.respond({
        ...headers,
        ':status': 200,
        'cache-control': 'no-store',
        'content-type': 'application/x-ndjson; charset=utf-8',
      });
    } else {
      markClosed();
    }

    return {
      close: () => {
        if (!stream.destroyed && !stream.closed) {
          stream.end();
        }
        markClosed();
      },
      closed: closedPromise,
      send: (event: unknown) =>
        new Promise<void>((resolve, reject) => {
          if (stream.destroyed || stream.closed) {
            reject(new SyncTransportError('connection-closed', 'Event stream is closed.'));
            return;
          }
          const line = encodeNdjsonLine(event);
          if (stream.write(line, 'utf8')) {
            resolve();
            return;
          }
          function onDrain(): void {
            stream.off('close', onClose);
            resolve();
          }
          function onClose(): void {
            stream.off('drain', onDrain);
            reject(
              new SyncTransportError('connection-closed', 'Event stream closed during write.'),
            );
          }
          stream.once('drain', onDrain);
          stream.once('close', onClose);
        }),
    };
  };

  return { openEventStream, sendError, sendJson, sendStream };
}
