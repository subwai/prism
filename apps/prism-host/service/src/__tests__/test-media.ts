import { HOST_MANAGEMENT_PATHS, LibraryRootResponseSchema, type PrismHost } from '#index';
import type { HostLibraryRuntime } from '#library/host-library';
import { entryThumbnailKey } from '#library/thumbnails/entry-thumbnail-key';
import { pairClientOverHttp2 } from '#server/__tests__/helpers';
import {
  generateDeviceIdentity,
  HOST_API_PATHS,
  Http2SyncClient,
  readBinaryFrames,
  type ThumbnailFrameHeader,
  ThumbnailFrameHeaderSchema,
  type ThumbnailStreamItem,
} from '@prism/sync';
import type { Readable } from 'node:stream';
import { crc32, deflateSync } from 'node:zlib';

function pngChunk(type: string, data: Uint8Array): Buffer {
  const header = Buffer.alloc(8);
  header.writeUInt32BE(data.byteLength, 0);
  header.write(type, 4, 4, 'ascii');
  const body = Buffer.concat([header.subarray(4), data]);
  const checksum = Buffer.alloc(4);
  checksum.writeUInt32BE(crc32(body), 0);
  return Buffer.concat([header, data, checksum]);
}

/** Builds a valid RGB PNG image buffer of `width x height` pixels using built-in `node:zlib`. */
export function makeSolidPng(width: number, height: number, rgb: [number, number, number]): Buffer {
  const [red, green, blue] = rgb;
  const signature = Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]);
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(width, 0);
  ihdr.writeUInt32BE(height, 4);
  // 8-bit color depth, RGB color type (2).
  ihdr[8] = 8;
  ihdr[9] = 2;

  const rowBytes = 1 + width * 3;
  const raw = Buffer.alloc(rowBytes * height);
  for (let row = 0; row < height; row += 1) {
    const rowStart = row * rowBytes;
    // Filter method 0 (None) at start of each scanline.
    raw[rowStart] = 0;
    for (let col = 0; col < width; col += 1) {
      const pixel = rowStart + 1 + col * 3;
      raw[pixel] = red;
      raw[pixel + 1] = green;
      raw[pixel + 2] = blue;
    }
  }

  return Buffer.concat([
    signature,
    pngChunk('IHDR', ihdr),
    pngChunk('IDAT', deflateSync(raw)),
    pngChunk('IEND', Buffer.alloc(0)),
  ]);
}

/** Reads an entire Node readable stream into one Buffer in tests. */
export async function readAllBytes(stream: Readable): Promise<Buffer> {
  const chunks: Buffer[] = [];
  for await (const chunk of stream) {
    chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk as Uint8Array));
  }
  return Buffer.concat(chunks);
}

/** Throws if `value` is null or undefined so tests avoid non-null assertions. */
export function requirePresent<Value>(value: Value | null | undefined, label: string): Value {
  if (value === null || value === undefined) {
    throw new Error(`Expected ${label} to be present.`);
  }
  return value;
}

/** Looks up an entry's numeric ID and canonical thumbnail key in `runtime`. */
export async function requireEntryAndKey(
  runtime: HostLibraryRuntime,
  entryId: string,
): Promise<{ entryNumber: number; thumbnailKey: string }> {
  const entryNumber = requirePresent(
    await runtime.library.catalog.call('entryNumber', entryId),
    `entryNumber(${entryId})`,
  );
  const record = requirePresent(runtime.findEntryByNumber(entryNumber), `record(${entryId})`);
  const thumbnailKey = requirePresent(entryThumbnailKey(record), `thumbnailKey(${entryId})`);
  return { entryNumber, thumbnailKey };
}

/** Requests a screen-order thumbnail stream and collects all decoded binary frames. */
export async function fetchThumbnailFrames(
  client: Http2SyncClient,
  items: readonly ThumbnailStreamItem[],
  maxInFlightBytes?: number,
): Promise<{ header: ThumbnailFrameHeader; payload: Uint8Array }[]> {
  const body = Buffer.from(
    JSON.stringify({
      items,
      ...(maxInFlightBytes === undefined ? {} : { maxInFlightBytes }),
    }),
    'utf8',
  );
  const response = await client.openStream({
    body,
    headers: {
      'content-length': String(body.byteLength),
      'content-type': 'application/json; charset=utf-8',
    },
    method: 'POST',
    path: HOST_API_PATHS.thumbnailsStream,
  });
  try {
    if (response.status !== 200) {
      throw new Error(`Unexpected thumbnail stream HTTP status ${response.status}.`);
    }
    const frames: { header: ThumbnailFrameHeader; payload: Uint8Array }[] = [];
    for await (const frame of readBinaryFrames(response.body, {
      schema: ThumbnailFrameHeaderSchema,
    })) {
      frames.push(frame);
    }
    return frames;
  } finally {
    response.close();
  }
}

/** Pairs an owner device over PAKE, connects an HTTP/2 client, and configures `libraryRoot`. */
export async function pairAndConfigureLibrary(
  host: PrismHost,
  libraryRoot: string,
  deviceId: string,
): Promise<{
  client: Http2SyncClient;
  ownerIdentity: ReturnType<typeof generateDeviceIdentity>;
}> {
  const ownerIdentity = generateDeviceIdentity({ commonName: 'Owner Mac' });
  await pairClientOverHttp2({
    clientIdentity: ownerIdentity,
    code: host.initialSetupCode ?? '',
    deviceId,
    deviceName: 'Owner Mac',
    origin: host.origin,
  });
  const client = await Http2SyncClient.connect({
    clientIdentity: ownerIdentity,
    mode: { expectedHostFingerprint: host.identity.spkiFingerprint, kind: 'pinned' },
    origin: host.origin,
  });
  await client.requestJson({
    body: { path: libraryRoot },
    method: 'PUT',
    path: HOST_MANAGEMENT_PATHS.libraryRoot,
    schema: LibraryRootResponseSchema,
  });
  const runtime = requirePresent(host.library, 'host.library');
  await runtime.waitUntilReady();
  return { client, ownerIdentity };
}
