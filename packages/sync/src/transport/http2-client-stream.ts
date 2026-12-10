import { cancelClientStream, normalizeHttp2Headers } from '#transport/http2-helpers';
import {
  type StreamRequestOptions,
  type SyncStreamResponse,
  SyncTransportError,
} from '#transport/types';
import type { ClientHttp2Session, IncomingHttpHeaders } from 'node:http2';
import { Readable } from 'node:stream';

export interface CombinedTimeoutSignal {
  cleanup?: () => void;
  isTimedOut: () => boolean;
  signal: AbortSignal | undefined;
}

/** Combines an optional caller `AbortSignal` with an optional `timeoutMs` deadline. */
export function createTimeoutSignal(
  signal: AbortSignal | undefined,
  timeoutMs: number | undefined,
): CombinedTimeoutSignal {
  if (timeoutMs === undefined) {
    return { isTimedOut: () => false, signal };
  }
  let timedOut = false;
  const controller = new AbortController();
  const timer = setTimeout(() => {
    timedOut = true;
    controller.abort();
  }, timeoutMs);
  timer.unref();
  const combined = signal ? AbortSignal.any([signal, controller.signal]) : controller.signal;
  return {
    cleanup: () => {
      clearTimeout(timer);
    },
    isTimedOut: () => timedOut,
    signal: combined,
  };
}

/** Extracts an `error` message from a JSON error response body, or falls back to status text. */
export function parseHttpErrorMessage(status: number, bodyText: string): string {
  try {
    const parsedError = JSON.parse(bodyText) as { error?: unknown };
    if (typeof parsedError.error === 'string' && parsedError.error.length > 0) {
      return parsedError.error;
    }
  } catch {
    // Keep generic message when the error body is not JSON.
  }
  return `Host returned HTTP ${status}.`;
}

/** Opens one multiplexed HTTP/2 client stream with abort, timeout, and streaming body support. */
export function openHttp2ClientStream(
  session: ClientHttp2Session,
  options: StreamRequestOptions,
): Promise<SyncStreamResponse> {
  const stream = session.request(
    { ...options.headers, ':method': options.method, ':path': options.path },
    { endStream: options.body === undefined },
  );

  if (options.body instanceof Readable) {
    options.body.pipe(stream);
    stream.once('close', () => {
      if (options.body instanceof Readable && !options.body.destroyed) {
        options.body.destroy();
      }
    });
  } else if (options.body !== undefined) {
    stream.end(options.body);
  }

  return new Promise<SyncStreamResponse>((resolve, reject) => {
    let settled = false;
    let timer: ReturnType<typeof setTimeout> | undefined;

    function cleanupHandshake(): void {
      if (timer) {
        clearTimeout(timer);
      }
      stream.off('response', onResponse);
      stream.off('error', onError);
      stream.off('close', onEarlyClose);
    }

    function fail(error: Error): void {
      if (settled) {
        return;
      }
      settled = true;
      cleanupHandshake();
      options.signal?.removeEventListener('abort', onAbort);
      reject(error);
    }

    function onAbort(): void {
      cancelClientStream(stream);
      fail(new SyncTransportError('aborted', 'Request aborted.'));
    }

    function onError(error: Error): void {
      fail(new SyncTransportError('connection-closed', error.message));
    }

    function onEarlyClose(): void {
      fail(
        new SyncTransportError(
          options.signal?.aborted ? 'aborted' : 'connection-closed',
          'Stream closed before response headers arrived.',
        ),
      );
    }

    function onResponse(rawHeaders: IncomingHttpHeaders): void {
      if (settled) {
        return;
      }
      settled = true;
      cleanupHandshake();

      const onBodyAbort = (): void => {
        cancelClientStream(stream);
      };
      options.signal?.removeEventListener('abort', onAbort);
      options.signal?.addEventListener('abort', onBodyAbort, { once: true });
      stream.once('close', () => {
        options.signal?.removeEventListener('abort', onBodyAbort);
      });
      stream.on('error', () => {
        // Stream resets mid-body surface to readers via close/error without crashing the process.
      });

      resolve({
        body: stream,
        close: () => {
          cancelClientStream(stream);
        },
        headers: normalizeHttp2Headers(rawHeaders),
        status: Number(rawHeaders[':status'] ?? 0),
      });
    }

    if (options.timeoutMs !== undefined) {
      timer = setTimeout(() => {
        cancelClientStream(stream);
        fail(new SyncTransportError('timeout', `Request timed out after ${options.timeoutMs}ms.`));
      }, options.timeoutMs);
      timer.unref();
    }

    options.signal?.addEventListener('abort', onAbort, { once: true });
    stream.once('response', onResponse);
    stream.once('error', onError);
    stream.once('close', onEarlyClose);
  });
}
