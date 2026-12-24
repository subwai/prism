import { HostControlApiError } from '#control/control-errors';
import type { ControlFileInfo } from '@prism/host-service/control';
import { errorMessage } from '@prism/shared';
import { request as httpRequest } from 'node:http';

/** The host's control server listens on this computer only. */
export const CONTROL_HOST = '127.0.0.1';

export interface ControlRequestOptions {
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

/** Sends one request to the host's control API with its token, and reads the JSON it answers. */
export function requestControlJson<ResponseBody>(
  connection: ControlFileInfo,
  options: ControlRequestOptions,
): Promise<ResponseBody> {
  return new Promise((resolve, reject) => {
    const payload = options.body === undefined ? undefined : JSON.stringify(options.body);
    const headers: Record<string, number | string> = {
      authorization: `Bearer ${connection.token}`,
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
        port: connection.port,
        signal: options.signal,
        timeout: options.timeoutMs,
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
