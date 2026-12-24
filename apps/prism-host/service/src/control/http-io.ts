import { parseProtocolMessage, SyncTransportError } from '@prism/sync';
import type { IncomingMessage, ServerResponse } from 'node:http';
import type { GenericSchema } from 'valibot';

/** Hard cap on local control JSON request bodies so malformed clients cannot exhaust memory. */
const MAX_CONTROL_BODY_BYTES = 64 * 1024;

/** Writes a JSON response with `Cache-Control: no-store` so tokens and codes are never cached. */
export function sendControlJson(
  res: ServerResponse,
  status: number,
  body: unknown,
  options: { closeConnection?: boolean } = {},
): void {
  const payload = JSON.stringify(body);
  const headers: Record<string, number | string> = {
    'cache-control': 'no-store',
    'content-length': Buffer.byteLength(payload),
    'content-type': 'application/json; charset=utf-8',
  };
  if (options.closeConnection) {
    headers.connection = 'close';
  }
  res.writeHead(status, headers);
  res.end(payload);
}

/** Writes a JSON error response from the local control server. */
export function sendControlError(res: ServerResponse, status: number, message: string): void {
  sendControlJson(res, status, { error: message }, { closeConnection: status === 413 });
}

function readRequestText(req: IncomingMessage): Promise<string> {
  return new Promise((resolve, reject) => {
    const chunks: Buffer[] = [];
    let totalBytes = 0;
    req.on('data', (chunk: Buffer) => {
      totalBytes += chunk.byteLength;
      if (totalBytes > MAX_CONTROL_BODY_BYTES) {
        // Paused rather than closed, so the answer still reaches the client.
        req.pause();
        reject(
          new SyncTransportError('protocol-error', 'Request body exceeds 64 KiB limit.', {
            status: 413,
          }),
        );
        return;
      }
      chunks.push(chunk);
    });
    req.on('end', () => {
      resolve(Buffer.concat(chunks).toString('utf8').trim());
    });
    req.on('error', () => {
      reject(new SyncTransportError('protocol-error', 'Failed to read request body.'));
    });
  });
}

/**
 * Reads a request's JSON body and checks it against `schema`, which gets `undefined` for an empty
 * body. Throws what `answerBadRequest` answers if the body is too large or isn't what it should be.
 */
export async function readControlJson<Body>(
  req: IncomingMessage,
  schema?: GenericSchema<unknown, Body>,
): Promise<Body> {
  const text = await readRequestText(req);
  let parsed: unknown;
  try {
    parsed = text === '' ? undefined : JSON.parse(text);
  } catch {
    throw new SyncTransportError('protocol-error', 'Request body must be valid JSON.');
  }
  return schema ? parseProtocolMessage(schema, parsed) : (parsed as Body);
}
