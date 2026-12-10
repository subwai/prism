import { ThumbnailFrameHeaderSchema } from '#protocol';
import {
  encodeBinaryFrame,
  encodeNdjsonLine,
  readBinaryFrames,
  readNdjsonStream,
  SyncTransportError,
} from '#transport';
import { Readable } from 'node:stream';
import { describe, expect, it } from 'vitest';

function chunkedReadable(buffer: Buffer, chunkSize: number): Readable {
  const chunks: Buffer[] = [];
  for (let offset = 0; offset < buffer.length; offset += chunkSize) {
    chunks.push(buffer.subarray(offset, offset + chunkSize));
  }
  return Readable.from(chunks);
}

describe('NDJSON event stream framing', () => {
  it('reconstructs newline-delimited JSON events split across small byte chunks', async () => {
    const raw = Buffer.from(
      `${encodeNdjsonLine({ kind: 'heartbeat', timestampMs: 1 })}${encodeNdjsonLine({
        kind: 'heartbeat',
        timestampMs: 2,
      })}`,
      'utf8',
    );

    const events: unknown[] = [];
    for await (const item of readNdjsonStream(chunkedReadable(raw, 5))) {
      events.push(item);
    }

    expect(events).toEqual([
      { kind: 'heartbeat', timestampMs: 1 },
      { kind: 'heartbeat', timestampMs: 2 },
    ]);
  });

  it('rejects lines that exceed the configured byte cap', async () => {
    const raw = Buffer.from(`${encodeNdjsonLine({ padding: 'x'.repeat(200) })}`, 'utf8');
    await expect(async () => {
      const items: unknown[] = [];
      for await (const item of readNdjsonStream(chunkedReadable(raw, 32), { maxLineBytes: 64 })) {
        items.push(item);
      }
      return items;
    }).rejects.toThrow(SyncTransportError);
  });
});

describe('length-prefixed binary stream framing', () => {
  it('encodes and decodes streamed thumbnail frames across arbitrary chunk splits', async () => {
    const payloadA = Buffer.from([1, 2, 3, 4, 5]);
    const payloadB = Buffer.alloc(0);

    const wire = Buffer.concat([
      encodeBinaryFrame(
        {
          byteLength: payloadA.length,
          contentType: 'image/webp',
          entry: 11,
          kind: 'thumbnail',
          thumbnailKey: 'thumb-11',
        },
        payloadA,
      ),
      encodeBinaryFrame(
        {
          entry: 12,
          kind: 'missing',
          thumbnailKey: 'thumb-12',
        },
        payloadB,
      ),
    ]);

    const frames = [];
    for await (const frame of readBinaryFrames(chunkedReadable(wire, 7), {
      schema: ThumbnailFrameHeaderSchema,
    })) {
      frames.push(frame);
    }

    expect(frames).toHaveLength(2);
    expect(frames[0]?.header).toEqual({
      byteLength: 5,
      contentType: 'image/webp',
      entry: 11,
      kind: 'thumbnail',
      thumbnailKey: 'thumb-11',
    });
    expect(Buffer.from(frames[0]?.payload ?? [])).toEqual(payloadA);
    expect(frames[1]?.header).toEqual({
      entry: 12,
      kind: 'missing',
      thumbnailKey: 'thumb-12',
    });
    expect(frames[1]?.payload.byteLength).toBe(0);
  });

  it('rejects oversize payloads and truncated frames', async () => {
    const wire = encodeBinaryFrame({ ok: true }, Buffer.alloc(128));
    await expect(async () => {
      const frames: unknown[] = [];
      for await (const frame of readBinaryFrames(chunkedReadable(wire, 16), {
        maxPayloadBytes: 64,
      })) {
        frames.push(frame);
      }
      return frames;
    }).rejects.toThrow(SyncTransportError);

    const truncated = wire.subarray(0, -5);
    await expect(async () => {
      const frames: unknown[] = [];
      for await (const frame of readBinaryFrames(chunkedReadable(truncated, 16))) {
        frames.push(frame);
      }
      return frames;
    }).rejects.toThrow(SyncTransportError);
  });
});
