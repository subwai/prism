import { uploadFile } from '#client/file-upload';
import { PRISM_HEADERS } from '#protocol/headers';
import type { StreamRequestOptions, SyncTransportClient } from '#transport/types';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { Readable } from 'node:stream';
import { buffer } from 'node:stream/consumers';
import { afterEach, describe, expect, it } from 'vitest';

const folders: string[] = [];

afterEach(() => {
  for (const folder of folders.splice(0)) {
    rmSync(folder, { force: true, recursive: true });
  }
});

function fileHolding(bytes: Buffer) {
  const folder = mkdtempSync(path.join(tmpdir(), 'prism-upload-'));
  folders.push(folder);
  const localPath = path.join(folder, 'photo.jpg');
  writeFileSync(localPath, bytes);
  return {
    contentHash: `sha256-4mib-blocks:${'0'.repeat(64)}`,
    localPath,
    sizeBytes: bytes.length,
  };
}

/** A host that holds `held` bytes of the upload already, and takes the rest. */
function fakeHost({ held, size }: { held: number; size: number }) {
  let received = held;
  const offsets: number[] = [];
  const client = {
    openStream: async (options: StreamRequestOptions) => {
      const offset = Number(options.headers?.[PRISM_HEADERS.uploadOffset]);
      offsets.push(offset);
      const bytes =
        options.body instanceof Readable
          ? await buffer(options.body)
          : Buffer.from(options.body ?? '');
      if (offset === received) {
        received += bytes.length;
      }
      const state =
        received >= size ? { kind: 'verified' } : { kind: 'receiving', receivedBytes: received };
      return {
        body: Readable.from([JSON.stringify(state)]),
        close: () => null,
        headers: {},
        status: 200,
      };
    },
    requestJson: () =>
      Promise.resolve({
        body:
          received >= size ? { kind: 'verified' } : { kind: 'receiving', receivedBytes: received },
        headers: {},
        status: 200,
      }),
  } as unknown as SyncTransportClient;
  return { client, offsets };
}

describe('uploadFile', () => {
  it('sends the file a piece at a time from where the host’s copy ends', async () => {
    const file = fileHolding(Buffer.alloc(25, 7));
    const { client, offsets } = fakeHost({ held: 5, size: 25 });
    const progress: number[] = [];

    const end = await uploadFile({
      client,
      file,
      onProgress: (bytes) => progress.push(bytes),
      pieceBytes: 10,
    });

    expect(end).toEqual({ kind: 'verified' });
    expect(offsets).toEqual([5, 15]);
    expect(progress).toEqual([5, 15]);
  });

  it('sends one empty piece for a file of no bytes', async () => {
    const file = fileHolding(Buffer.alloc(0));
    const { client, offsets } = fakeHost({ held: 0, size: 0 });
    // The host says it is receiving until the empty piece arrives.
    const asking = {
      ...client,
      requestJson: () =>
        Promise.resolve({
          body: { kind: 'receiving', receivedBytes: 0 },
          headers: {},
          status: 200,
        }),
    };

    expect(await uploadFile({ client: asking as unknown as SyncTransportClient, file })).toEqual({
      kind: 'verified',
    });
    expect(offsets).toEqual([0]);
  });
});
