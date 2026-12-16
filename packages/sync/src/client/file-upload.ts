import { PRISM_HEADERS } from '#protocol/headers';
import {
  buildUploadPath,
  type UploadName,
  type UploadState,
  UploadStateSchema,
} from '#protocol/uploads';
import { HOST_API_VERSION } from '#protocol/versions';
import { type SyncTransportClient, SyncTransportError } from '#transport/types';
import { createReadStream } from 'node:fs';
import { text } from 'node:stream/consumers';
import { parse } from 'valibot';

// How a device uploads a file it added, in the steps `protocol/uploads.ts` describes: ask how
// much of it the host holds, then send the rest a piece at a time, each piece from where the
// host's copy ends. An upload cut off midway picks up from there on the next try.

const API_VERSION_HEADERS = { [PRISM_HEADERS.apiVersion]: String(HOST_API_VERSION) };

/**
 * How much one request sends. Small enough that a request cut off loses little and the host
 * answers often, large enough that requests cost little beside the bytes: 8 MB takes about a
 * second on a 70 Mbit/s uplink.
 */
export const UPLOAD_PIECE_BYTES = 8 * 1024 * 1024;

/** A file to upload: its name on the host, and where it is on this device. */
export interface FileToUpload extends UploadName {
  localPath: string;
}

/** How an upload ended: the host holds the whole file, or the bytes didn't match the hash. */
export type UploadEnd = Extract<UploadState, { kind: 'verified' } | { kind: 'wrong-hash' }>;

export interface FileUploadOptions {
  client: SyncTransportClient;
  file: FileToUpload;
  /** Told how many of the file's bytes the host holds, after each piece. */
  onProgress?: (receivedBytes: number) => void;
  pieceBytes?: number;
  signal?: AbortSignal;
  timeoutMs?: number;
}

/** Asks the host how much of `file` it holds. */
async function askUploadState(options: FileUploadOptions): Promise<UploadState> {
  const { body } = await options.client.requestJson({
    headers: API_VERSION_HEADERS,
    method: 'GET',
    path: buildUploadPath(options.file),
    schema: UploadStateSchema,
    signal: options.signal,
    timeoutMs: options.timeoutMs,
  });
  return body;
}

/** Sends the piece of `file` that starts at `offset`; returns what the host holds then. */
async function sendPiece(options: FileUploadOptions, offset: number): Promise<UploadState> {
  const { client, file, signal, timeoutMs } = options;
  const pieceBytes = options.pieceBytes ?? UPLOAD_PIECE_BYTES;
  const end = Math.min(file.sizeBytes, offset + pieceBytes);
  const response = await client.openStream({
    // A file of no bytes still sends one empty piece, which the host checks.
    body:
      end > offset
        ? createReadStream(file.localPath, { end: end - 1, start: offset })
        : new Uint8Array(0),
    headers: {
      ...API_VERSION_HEADERS,
      'content-length': String(end - offset),
      'content-type': 'application/octet-stream',
      [PRISM_HEADERS.uploadOffset]: String(offset),
    },
    method: 'POST',
    path: buildUploadPath(file),
    signal,
    timeoutMs,
  });
  const answer = await text(response.body);
  if (response.status !== 200) {
    throw new SyncTransportError('http-error', `Upload refused: ${answer}`, {
      status: response.status,
    });
  }
  return parse(UploadStateSchema, JSON.parse(answer));
}

/**
 * Uploads `file` to the primary host, from where the host's copy ends, until the host holds it
 * whole. Throws if the host can't be reached or refuses the upload; the next try resumes.
 */
export async function uploadFile(options: FileUploadOptions): Promise<UploadEnd> {
  let state = await askUploadState(options);
  for (;;) {
    switch (state.kind) {
      case 'verified':
      case 'wrong-hash': {
        return state;
      }
      case 'receiving':
      case 'wrong-offset': {
        const offset = state.receivedBytes;
        options.onProgress?.(offset);
        state = await sendPiece(options, offset);
        if (state.kind === 'receiving' && state.receivedBytes <= offset) {
          // Without this, a host that keeps none of what it is sent would be sent it forever.
          throw new Error('The host kept none of the upload’s bytes.');
        }
        break;
      }
      default: {
        return state satisfies never;
      }
    }
  }
}
