import type { Readable } from 'node:stream';
import type { GenericSchema } from 'valibot';

export type HttpMethod = 'GET' | 'POST' | 'PUT' | 'DELETE' | 'HEAD';

export type SyncHeaders = Readonly<Record<string, string | readonly string[] | undefined>>;

export type SyncTransportErrorCode =
  | 'pin-mismatch'
  | 'unauthorized'
  | 'http-error'
  | 'timeout'
  | 'aborted'
  | 'connection-closed'
  | 'protocol-error';

/** Structured error raised by the sync transport layer. */
export class SyncTransportError extends Error {
  readonly code: SyncTransportErrorCode;
  readonly status?: number;

  constructor(code: SyncTransportErrorCode, message: string, options: { status?: number } = {}) {
    super(message);
    this.name = 'SyncTransportError';
    this.code = code;
    this.status = options.status;
  }
}

export interface JsonRequestOptions<TResponse> {
  body?: unknown;
  headers?: Readonly<Record<string, string>>;
  /** Upper bound on buffered JSON response size in bytes. Defaults to 16 MiB. */
  maxResponseBytes?: number;
  method: HttpMethod;
  path: string;
  schema?: GenericSchema<unknown, TResponse>;
  signal?: AbortSignal;
  timeoutMs?: number;
}

export interface JsonResponse<TResponse> {
  body: TResponse;
  headers: SyncHeaders;
  status: number;
}

export interface StreamRequestOptions {
  body?: Uint8Array | Readable | string;
  headers?: Readonly<Record<string, string>>;
  method: HttpMethod;
  path: string;
  signal?: AbortSignal;
  timeoutMs?: number;
}

export interface SyncStreamResponse {
  /** Streaming response body; callers read incrementally without buffering whole payloads. */
  body: Readable;
  /** Cancels or closes this individual stream without closing the underlying session. */
  close: () => void;
  headers: SyncHeaders;
  status: number;
}

export interface EventStreamOptions<TEvent> {
  headers?: Readonly<Record<string, string>>;
  path: string;
  schema?: GenericSchema<unknown, TEvent>;
  signal?: AbortSignal;
  timeoutMs?: number;
}

/**
 * Protocol-agnostic client transport interface so HTTP/3 can sit beside HTTP/2 later without
 * changing callers.
 */
export interface SyncTransportClient {
  /** Closes the underlying multiplexed session gracefully. */
  close: () => Promise<void>;
  /** Opens a multiplexed binary request/response stream (snapshots, originals, thumbnails). */
  openStream: (options: StreamRequestOptions) => Promise<SyncStreamResponse>;
  /** Verified SPKI public-key fingerprint (`sha256:<hex>`) of the connected host. */
  readonly peerFingerprint: string;
  /** Sends a multiplexed JSON RPC/REST request and parses the JSON response. */
  requestJson: <TResponse>(
    options: JsonRequestOptions<TResponse>,
  ) => Promise<JsonResponse<TResponse>>;
  /** Opens a server-to-client live event stream and yields parsed events until closed or aborted. */
  subscribeEvents: <TEvent>(options: EventStreamOptions<TEvent>) => Promise<AsyncIterable<TEvent>>;
}

export interface SyncServerRequest {
  headers: SyncHeaders;
  method: string;
  /** Request pathname without query string. */
  path: string;
  /** Verified SPKI fingerprint of the client's TLS cert, or `null` if none was sent. */
  peerFingerprint: string | null;
  query: URLSearchParams;
  /** Reads and parses a bounded JSON request body (default cap: 4 MiB). */
  readJson: <TBody>(schema?: GenericSchema<unknown, TBody>, maxBytes?: number) => Promise<TBody>;
  /** Aborted when the client cancels or closes this stream. */
  signal: AbortSignal;
  /** Raw incoming request stream. */
  stream: Readable;
}

export interface SyncEventSink {
  close: () => void;
  readonly closed: Promise<void>;
  /** Writes one event line to the stream, respecting backpressure. */
  send: (event: unknown) => Promise<void>;
}

export interface SyncServerResponse {
  /** Begins a long-lived server-to-client NDJSON push stream. */
  openEventStream: (headers?: Readonly<Record<string, string>>) => SyncEventSink;
  sendError: (status: number, message: string) => void;
  sendJson: (status: number, body: unknown, headers?: Readonly<Record<string, string>>) => void;
  /** Streams `readable` directly to the peer with backpressure and aborts it on client cancel. */
  sendStream: (
    status: number,
    readable: Readable,
    headers?: Readonly<Record<string, string>>,
  ) => Promise<void>;
}

export type SyncRequestHandler = (
  request: SyncServerRequest,
  response: SyncServerResponse,
) => Promise<void> | void;

export type SyncAuthorizer = (context: {
  method: string;
  path: string;
  peerFingerprint: string | null;
}) => Promise<boolean> | boolean;

/** Protocol-agnostic server transport interface. */
export interface SyncTransportServer {
  readonly address: { host: string; port: number };
  close: () => Promise<void>;
}
