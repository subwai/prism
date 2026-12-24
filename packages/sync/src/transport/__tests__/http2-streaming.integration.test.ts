import { generateDeviceIdentity } from '#auth';
import {
  buildOriginalRangeHeaders,
  clampByteRange,
  formatContentRangeHeader,
  HOST_API_PATHS,
  type HostEvent,
  HostEventSchema,
  parseContentRangeHeader,
  parseOriginalRangeHeaders,
  ThumbnailFrameHeaderSchema,
} from '#protocol';
import {
  encodeBinaryFrame,
  Http2SyncClient,
  Http2SyncServer,
  readBinaryFrames,
  SyncTransportError,
} from '#transport';
import { Readable } from 'node:stream';
import { describe, expect, it } from 'vitest';

async function collectStream(readable: Readable): Promise<Buffer> {
  const chunks: Buffer[] = [];
  for await (const chunk of readable) {
    chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk as Uint8Array));
  }
  return Buffer.concat(chunks);
}

describe('HTTP/2 loopback multiplexing, streaming, events, and cancellation', () => {
  it('multiplexes JSON, streams binary ranges and thumbnails, pushes events, and isolates stream cancellation', async () => {
    const host = generateDeviceIdentity({ commonName: 'media-host' });
    const clientIdentity = generateDeviceIdentity({ commonName: 'media-client' });
    const sampleFile = Buffer.alloc(16_384);
    for (let index = 0; index < sampleFile.length; index += 1) {
      sampleFile[index] = index % 251;
    }

    let slowStreamDestroyed = false;

    const server = await Http2SyncServer.listen({
      authorize: ({ peerFingerprint }) => peerFingerprint === clientIdentity.fingerprint,
      handler: async (request, response) => {
        if (request.path.startsWith('/echo/')) {
          const itemId = request.path.slice('/echo/'.length);
          response.sendJson(200, { itemId });
          return;
        }
        if (request.path === '/api/v1/originals/42') {
          const parsed = parseOriginalRangeHeaders(request.headers);
          const clamped = parsed?.range
            ? clampByteRange(parsed.range, sampleFile.length)
            : { end: sampleFile.length - 1, kind: 'ok' as const, start: 0 };
          if (clamped.kind !== 'ok') {
            response.sendError(416, 'Range not satisfiable.');
            return;
          }
          const slice = sampleFile.subarray(clamped.start, clamped.end + 1);
          await response.sendStream(206, Readable.from([slice]), {
            'accept-ranges': 'bytes',
            'content-range': formatContentRangeHeader({
              end: clamped.end,
              start: clamped.start,
              total: sampleFile.length,
            }),
          });
          return;
        }
        if (request.path === HOST_API_PATHS.thumbnailsStream) {
          const payload = Buffer.from([10, 20, 30, 40]);
          const frame = encodeBinaryFrame(
            {
              byteLength: payload.length,
              contentType: 'image/webp',
              entry: 42,
              kind: 'thumbnail',
              thumbnailKey: 'k-42',
            },
            payload,
          );
          await response.sendStream(200, Readable.from([frame]), {
            'content-type': 'application/octet-stream',
          });
          return;
        }
        if (request.path === HOST_API_PATHS.events) {
          const sink = response.openEventStream();
          await sink.send({
            catalogEpoch: 'epoch-1',
            detailsOnly: false,
            kind: 'catalog-changed',
            latestChangeNumber: 77,
            libraryId: 'lib-1',
            timestampMs: 1_700_000_000_000,
          });
          await sink.send({ kind: 'heartbeat', timestampMs: 1_700_000_001_000 });
          sink.close();
          return;
        }
        if (request.path === '/stalled-headers') {
          await new Promise<void>((resolve) => {
            request.signal.addEventListener('abort', () => resolve(), { once: true });
          });
          return;
        }
        if (request.path === '/slow') {
          const slowSource = new Readable({
            destroy(error, callback) {
              slowStreamDestroyed = true;
              callback(error);
            },
            read() {
              // Stays open until cancelled by the client.
            },
          });
          await response.sendStream(200, slowSource);
          return;
        }
        response.sendError(404, 'Not found');
      },
      identity: host,
    });

    const origin = `https://${server.address.host}:${server.address.port}`;
    const client = await Http2SyncClient.connect({
      clientIdentity,
      mode: { expectedHostFingerprint: host.fingerprint, kind: 'pinned' },
      origin,
    });

    try {
      // 1. Multiplex 12 concurrent JSON requests over the single HTTP/2 session.
      const ids = Array.from({ length: 12 }, (unused, index) => {
        expect(unused).toBeUndefined();
        return String(index);
      });
      const concurrent = await Promise.all(
        ids.map((itemId) =>
          client.requestJson<{ itemId: string }>({
            method: 'GET',
            path: `/echo/${itemId}`,
          }),
        ),
      );
      expect(concurrent.map((reply) => reply.body.itemId)).toEqual(ids);

      // 2. Binary byte-range streaming for originals.
      const rangeResponse = await client.openStream({
        headers: buildOriginalRangeHeaders({
          expectedSize: sampleFile.length,
          range: { end: 4095, start: 1024 },
        }),
        method: 'GET',
        path: '/api/v1/originals/42',
      });
      expect(rangeResponse.status).toBe(206);
      expect(parseContentRangeHeader(String(rangeResponse.headers['content-range']))).toEqual({
        end: 4095,
        start: 1024,
        total: sampleFile.length,
      });
      const rangeBytes = await collectStream(rangeResponse.body);
      expect(rangeBytes).toEqual(sampleFile.subarray(1024, 4096));

      // 3. Framed binary thumbnail stream.
      const thumbStream = await client.openStream({
        method: 'POST',
        path: HOST_API_PATHS.thumbnailsStream,
      });
      const frames = [];
      for await (const frame of readBinaryFrames(thumbStream.body, {
        schema: ThumbnailFrameHeaderSchema,
      })) {
        frames.push(frame);
      }
      expect(frames).toHaveLength(1);
      expect(frames[0]?.header).toMatchObject({ entry: 42, kind: 'thumbnail' });

      // 4. Server-to-client live push events.
      const receivedEvents: HostEvent[] = [];
      const eventStream = await client.subscribeEvents({
        path: HOST_API_PATHS.events,
        schema: HostEventSchema,
      });
      for await (const event of eventStream) {
        receivedEvents.push(event);
      }
      expect(receivedEvents).toHaveLength(2);
      expect(receivedEvents[0]).toMatchObject({ kind: 'catalog-changed', latestChangeNumber: 77 });

      // 5. Per-stream cancellation cancels only that stream without closing the shared session.
      const controller = new AbortController();
      const slowResponse = await client.openStream({
        method: 'GET',
        path: '/slow',
        signal: controller.signal,
      });
      controller.abort();
      await expect(collectStream(slowResponse.body)).rejects.toThrow();

      // The shared HTTP/2 session still works immediately after cancelling one stream.
      const afterCancel = await client.requestJson<{ itemId: string }>({
        method: 'GET',
        path: '/echo/after-cancel',
      });
      expect(afterCancel.body).toEqual({ itemId: 'after-cancel' });
      expect(slowStreamDestroyed).toBe(true);

      // 6. Per-request timeouts fail with `timeout` (both stalled headers and stalled JSON body).
      await expect(
        client.openStream({
          method: 'GET',
          path: '/stalled-headers',
          timeoutMs: 50,
        }),
      ).rejects.toMatchObject({ code: 'timeout' });

      await expect(
        client.requestJson({
          method: 'GET',
          path: '/slow',
          timeoutMs: 50,
        }),
      ).rejects.toBeInstanceOf(SyncTransportError);
    } finally {
      await client.close();
      await server.close();
    }
  });
});
