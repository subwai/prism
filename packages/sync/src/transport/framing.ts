import { parseProtocolMessage } from '#protocol';
import { SyncTransportError } from '#transport/types';
import type { Readable } from 'node:stream';
import type { GenericSchema } from 'valibot';

const DEFAULT_MAX_LINE_BYTES = 1024 * 1024;
const DEFAULT_MAX_HEADER_BYTES = 64 * 1024;
const DEFAULT_MAX_PAYLOAD_BYTES = 16 * 1024 * 1024;
const FRAME_PREFIX_BYTES = 8;

export interface ReadNdjsonOptions<TItem> {
  maxLineBytes?: number;
  schema?: GenericSchema<unknown, TItem>;
  signal?: AbortSignal;
}

export interface ReadBinaryFramesOptions<THeader> {
  maxHeaderBytes?: number;
  maxPayloadBytes?: number;
  schema?: GenericSchema<unknown, THeader>;
  signal?: AbortSignal;
}

export interface BinaryFrame<THeader> {
  header: THeader;
  payload: Uint8Array;
}

/** Encodes a single value as a newline-delimited JSON line. */
export function encodeNdjsonLine(value: unknown): string {
  return `${JSON.stringify(value)}\n`;
}

function parseJsonItem<TItem>(text: string, schema?: GenericSchema<unknown, TItem>): TItem {
  let parsed: unknown;
  try {
    parsed = JSON.parse(text);
  } catch {
    throw new SyncTransportError('protocol-error', 'Received invalid JSON in stream.');
  }
  return schema ? parseProtocolMessage(schema, parsed) : (parsed as TItem);
}

/**
 * Incrementally parses newline-delimited JSON events from a readable stream without buffering the
 * whole stream in memory.
 */
export async function* readNdjsonStream<TItem>(
  readable: Readable,
  options: ReadNdjsonOptions<TItem> = {},
): AsyncGenerator<TItem> {
  const maxLineBytes = options.maxLineBytes ?? DEFAULT_MAX_LINE_BYTES;
  let buffered: Buffer = Buffer.alloc(0);

  for await (const rawChunk of readable) {
    if (options.signal?.aborted) {
      throw new SyncTransportError('aborted', 'Event stream aborted.');
    }
    const chunk = Buffer.isBuffer(rawChunk) ? rawChunk : Buffer.from(rawChunk as Uint8Array);
    buffered = buffered.length === 0 ? chunk : Buffer.concat([buffered, chunk]);

    let newlineIndex = buffered.indexOf(0x0a);
    while (newlineIndex !== -1) {
      if (newlineIndex > maxLineBytes) {
        throw new SyncTransportError('protocol-error', 'NDJSON event line exceeded size limit.');
      }
      const line = buffered.subarray(0, newlineIndex).toString('utf8').trim();
      buffered = buffered.subarray(newlineIndex + 1);
      if (line.length > 0) {
        yield parseJsonItem(line, options.schema);
      }
      newlineIndex = buffered.indexOf(0x0a);
    }

    if (buffered.length > maxLineBytes) {
      throw new SyncTransportError('protocol-error', 'NDJSON event line exceeded size limit.');
    }
  }

  if (options.signal?.aborted) {
    throw new SyncTransportError('aborted', 'Event stream aborted.');
  }

  const trailing = buffered.toString('utf8').trim();
  if (trailing.length > 0) {
    yield parseJsonItem(trailing, options.schema);
  }
}

/**
 * Encodes a length-prefixed binary frame (`[headerLen u32be][payloadLen u32be][headerJson][bytes]`)
 * for streaming sequences such as screen-order thumbnails over a single HTTP/2 stream.
 */
export function encodeBinaryFrame(header: unknown, payload: Uint8Array): Buffer {
  const headerBytes = Buffer.from(JSON.stringify(header), 'utf8');
  const prefix = Buffer.alloc(FRAME_PREFIX_BYTES);
  prefix.writeUInt32BE(headerBytes.length, 0);
  prefix.writeUInt32BE(payload.byteLength, 4);
  return Buffer.concat([prefix, headerBytes, payload]);
}

/**
 * Incrementally reads length-prefixed binary frames from a readable stream, enforcing strict upper
 * bounds on each frame's header and payload size so memory stays bounded.
 */
export async function* readBinaryFrames<THeader>(
  readable: Readable,
  options: ReadBinaryFramesOptions<THeader> = {},
): AsyncGenerator<BinaryFrame<THeader>> {
  const maxHeaderBytes = options.maxHeaderBytes ?? DEFAULT_MAX_HEADER_BYTES;
  const maxPayloadBytes = options.maxPayloadBytes ?? DEFAULT_MAX_PAYLOAD_BYTES;
  let buffered: Buffer = Buffer.alloc(0);

  for await (const rawChunk of readable) {
    if (options.signal?.aborted) {
      throw new SyncTransportError('aborted', 'Binary frame stream aborted.');
    }
    const chunk = Buffer.isBuffer(rawChunk) ? rawChunk : Buffer.from(rawChunk as Uint8Array);
    buffered = buffered.length === 0 ? chunk : Buffer.concat([buffered, chunk]);

    while (buffered.length >= FRAME_PREFIX_BYTES) {
      const headerLength = buffered.readUInt32BE(0);
      const payloadLength = buffered.readUInt32BE(4);
      if (headerLength > maxHeaderBytes) {
        throw new SyncTransportError('protocol-error', 'Binary frame header exceeded size limit.');
      }
      if (payloadLength > maxPayloadBytes) {
        throw new SyncTransportError('protocol-error', 'Binary frame payload exceeded size limit.');
      }
      const totalFrameBytes = FRAME_PREFIX_BYTES + headerLength + payloadLength;
      if (buffered.length < totalFrameBytes) {
        break;
      }

      const headerStart = FRAME_PREFIX_BYTES;
      const payloadStart = headerStart + headerLength;
      const headerText = buffered.subarray(headerStart, payloadStart).toString('utf8');
      const payload = new Uint8Array(buffered.subarray(payloadStart, totalFrameBytes));
      buffered = buffered.subarray(totalFrameBytes);

      const header = parseJsonItem(headerText, options.schema);
      yield { header, payload };
    }
  }

  if (options.signal?.aborted) {
    throw new SyncTransportError('aborted', 'Binary frame stream aborted.');
  }

  if (buffered.length > 0) {
    throw new SyncTransportError('protocol-error', 'Binary frame stream ended mid-frame.');
  }
}
