import type { IncomingMessage, ServerResponse } from 'node:http';
import { type BaseIssue, type BaseSchema, type InferOutput, safeParse } from 'valibot';

/** Hard cap on local control JSON request bodies so malformed clients cannot exhaust memory. */
const MAX_CONTROL_BODY_BYTES = 64 * 1024;

type ReadBodyResult<Output> =
  | { kind: 'ok'; value: Output }
  | { kind: 'error'; message: string; status: number };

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

function readRawRequestBody(
  req: IncomingMessage,
): Promise<{ kind: 'ok'; text: string } | { kind: 'error'; message: string; status: number }> {
  return new Promise((resolve) => {
    const chunks: Buffer[] = [];
    let totalBytes = 0;
    let settled = false;

    const finish = (
      result: { kind: 'ok'; text: string } | { kind: 'error'; message: string; status: number },
    ): void => {
      if (settled) {
        return;
      }
      settled = true;
      resolve(result);
    };

    req.on('data', (chunk: Buffer | string) => {
      if (settled) {
        return;
      }
      const buffer = typeof chunk === 'string' ? Buffer.from(chunk) : chunk;
      totalBytes += buffer.byteLength;
      if (totalBytes > MAX_CONTROL_BODY_BYTES) {
        req.pause();
        finish({ kind: 'error', message: 'Request body exceeds 64 KiB limit.', status: 413 });
        return;
      }
      chunks.push(buffer);
    });

    req.on('end', () => {
      finish({ kind: 'ok', text: Buffer.concat(chunks).toString('utf8') });
    });

    req.on('error', () => {
      finish({ kind: 'error', message: 'Failed to read request body.', status: 400 });
    });
  });
}

/** Reads, size-caps, JSON-parses, and Valibot-validates a local control API request body. */
export async function readControlJsonBody<
  Schema extends BaseSchema<unknown, unknown, BaseIssue<unknown>>,
>(
  req: IncomingMessage,
  schema: Schema,
  options: { allowEmpty?: boolean } = {},
): Promise<ReadBodyResult<InferOutput<Schema>>> {
  const raw = await readRawRequestBody(req);
  if (raw.kind !== 'ok') {
    return raw;
  }

  let parsedJson: unknown;
  const trimmed = raw.text.trim();
  if (trimmed.length === 0 && options.allowEmpty) {
    parsedJson = {};
  } else {
    try {
      parsedJson = JSON.parse(trimmed);
    } catch {
      return { kind: 'error', message: 'Request body must be valid JSON.', status: 400 };
    }
  }

  const validated = safeParse(schema, parsedJson);
  if (!validated.success) {
    const [firstIssue] = validated.issues;
    return {
      kind: 'error',
      message: firstIssue?.message ?? 'Invalid request payload.',
      status: 400,
    };
  }
  return { kind: 'ok', value: validated.output };
}

/** Whether `req` has the method a route takes, or answers that it doesn't. */
export function requireMethod(
  req: IncomingMessage,
  res: ServerResponse,
  expected: string,
): boolean {
  if (req.method === expected) {
    return true;
  }
  sendControlError(res, 405, 'Method not allowed.');
  return false;
}
