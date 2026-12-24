import type { HostManager } from '#hosts/manager';
import {
  PREVIEW_PAYLOAD,
  startMediaHostFixture,
  VIDEO_PAYLOAD,
} from '#photos/main/media-protocol/__tests__/fake-media-host';
import {
  handleMediaRequest,
  originalURL,
  previewURL,
} from '#photos/main/media-protocol/media-protocol';
import {
  closeSession,
  openHostSession,
  sessionStorageKey,
  sessionWithId,
} from '#photos/main/sessions';
import { thumbnailCache, thumbnailFile } from '@prism/media';
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { describe, expect, onTestFinished, test } from 'vitest';

const TEST_ORIGIN = 'app://app';

describe('Host session and media: protocol streaming', () => {
  test('serves cached thumbnails from the local 5 GB cache with zero host network calls', async () => {
    const fixture = await startMediaHostFixture();
    const cacheDir = await mkdtemp(path.join(tmpdir(), 'prism-thumb-cache-'));
    onTestFinished(() => rm(cacheDir, { force: true, recursive: true }));
    const cache = thumbnailCache(cacheDir);

    const key = 'a'.repeat(64);
    const thumbBytes = Buffer.from('cached-webp-thumbnail');
    const cachedFilePath = thumbnailFile(cache.directory, key);
    await mkdir(path.dirname(cachedFilePath), { recursive: true });
    await writeFile(cachedFilePath, thumbBytes);

    const owner = 9001;
    const session = openHostSession(owner, {
      hostId: fixture.hostId,
      libraryId: 'lib-media-1',
      locateOriginal: () => Promise.resolve({ entry: 99, hostId: fixture.hostId }),
    });
    onTestFinished(() => closeSession(owner));

    expect(sessionStorageKey(session)).toBe(`host:${fixture.hostId}:lib-media-1`);
    expect(sessionWithId(session.id)).toBe(session);

    const byKeyResponse = await handleMediaRequest(new Request(`media://thumbnail/${key}.webp`), {
      openHostStream: (id, opts) => fixture.manager.openMediaStream(id, opts),
      origin: () => TEST_ORIGIN,
      thumbnailCache: () => cache,
    });
    expect(byKeyResponse.status).toBe(200);
    expect(Buffer.from(await byKeyResponse.arrayBuffer())).toEqual(thumbBytes);

    const byEntryResponse = await handleMediaRequest(
      new Request(`media://thumbnail/${session.id}/42?thumbnailKey=${key}`),
      {
        openHostStream: (id, opts) => fixture.manager.openMediaStream(id, opts),
        origin: () => TEST_ORIGIN,
        thumbnailCache: () => cache,
      },
    );
    expect(byEntryResponse.status).toBe(200);
    expect(Buffer.from(await byEntryResponse.arrayBuffer())).toEqual(thumbBytes);

    // Cache miss returns 404 immediately without touching the host.
    const missResponse = await handleMediaRequest(
      new Request(`media://thumbnail/${session.id}/42?thumbnailKey=${'b'.repeat(64)}`),
      {
        openHostStream: (id, opts) => fixture.manager.openMediaStream(id, opts),
        origin: () => TEST_ORIGIN,
        thumbnailCache: () => cache,
      },
    );
    expect(missResponse.status).toBe(404);
    expect(fixture.hostRequests).toEqual([]);
  });

  test('streams full originals, HEAD headers, byte ranges (206/416), and previews over HTTP/2', async () => {
    const fixture = await startMediaHostFixture();
    const owner = 9002;
    const session = openHostSession(owner, {
      hostId: fixture.hostId,
      libraryId: 'lib-media-1',
      locateOriginal: (entryId) =>
        Promise.resolve(
          entryId === 'Trips/clip.mp4' ? { entry: 42, hostId: fixture.hostId } : null,
        ),
    });
    onTestFinished(() => closeSession(owner));

    const deps = {
      openHostStream: (id: string, opts: Parameters<HostManager['openMediaStream']>[1]) =>
        fixture.manager.openMediaStream(id, opts),
      origin: () => TEST_ORIGIN,
    };

    const full = await handleMediaRequest(
      new Request(originalURL(session.id, 'Trips/clip.mp4')),
      deps,
    );
    expect(full.status).toBe(200);
    expect(full.headers.get('Access-Control-Allow-Origin')).toBe(TEST_ORIGIN);
    expect(full.headers.get('Accept-Ranges')).toBe('bytes');
    expect(full.headers.get('Content-Type')).toBe('video/mp4');
    expect(full.headers.get('Content-Length')).toBe(String(VIDEO_PAYLOAD.byteLength));
    expect(Buffer.from(await full.arrayBuffer())).toEqual(VIDEO_PAYLOAD);

    const head = await handleMediaRequest(
      new Request(originalURL(session.id, 'Trips/clip.mp4'), { method: 'HEAD' }),
      deps,
    );
    expect(head.status).toBe(200);
    expect(head.headers.get('Content-Length')).toBe(String(VIDEO_PAYLOAD.byteLength));
    expect(await head.text()).toBe('');

    const partial = await handleMediaRequest(
      new Request(originalURL(session.id, 'Trips/clip.mp4'), { headers: { Range: 'bytes=4-11' } }),
      deps,
    );
    expect(partial.status).toBe(206);
    expect(partial.headers.get('Content-Range')).toBe(`bytes 4-11/${VIDEO_PAYLOAD.byteLength}`);
    expect(partial.headers.get('Content-Length')).toBe('8');
    expect(partial.headers.get('Accept-Ranges')).toBe('bytes');
    expect(await partial.text()).toBe('456789AB');

    const unsatisfiable = await handleMediaRequest(
      new Request(originalURL(session.id, 'Trips/clip.mp4'), { headers: { Range: 'bytes=500-' } }),
      deps,
    );
    expect(unsatisfiable.status).toBe(416);
    expect(unsatisfiable.headers.get('Content-Range')).toBe(`bytes */${VIDEO_PAYLOAD.byteLength}`);

    const preview = await handleMediaRequest(
      new Request(
        previewURL(session.id, 'Trips/clip.mp4', { format: 'webp', maxDimensionPx: 1280 }),
      ),
      deps,
    );
    expect(preview.status).toBe(200);
    expect(preview.headers.get('Content-Type')).toBe('image/webp');
    expect(Buffer.from(await preview.arrayBuffer())).toEqual(PREVIEW_PAYLOAD);
    expect(fixture.hostRequests).toContain(
      'GET /api/v1/previews/42?maxDimensionPx=1280&format=webp',
    );

    const queryPreview = await handleMediaRequest(
      new Request(`${originalURL(session.id, 'Trips/clip.mp4')}?preview=1&maxDimensionPx=2048`),
      deps,
    );
    expect(queryPreview.status).toBe(200);
    expect(Buffer.from(await queryPreview.arrayBuffer())).toEqual(PREVIEW_PAYLOAD);
    expect(fixture.hostRequests).toContain('GET /api/v1/previews/42?maxDimensionPx=2048');
  });

  test('cancels the upstream HTTP/2 stream when the request AbortSignal aborts mid-stream', async () => {
    const fixture = await startMediaHostFixture();
    const owner = 9003;
    const session = openHostSession(owner, {
      hostId: fixture.hostId,
      libraryId: 'lib-media-1',
      locateOriginal: () => Promise.resolve({ entry: 99, hostId: fixture.hostId }),
    });
    onTestFinished(() => closeSession(owner));

    const controller = new AbortController();
    const response = await handleMediaRequest(
      new Request(originalURL(session.id, 'Trips/long.mov'), { signal: controller.signal }),
      {
        openHostStream: (id, opts) => fixture.manager.openMediaStream(id, opts),
        origin: () => TEST_ORIGIN,
      },
    );
    expect(response.status).toBe(200);

    const reader = response.body?.getReader();
    expect(reader).toBeDefined();
    const first = await reader?.read();
    expect(Buffer.from(first?.value ?? []).toString('utf8')).toContain('chunk-0|');

    controller.abort();
    await reader?.cancel().catch(() => null);

    await expect(fixture.slowStreamAborted).resolves.toBe(true);
  });

  test('cancels the upstream HTTP/2 stream when the Web ReadableStream reader cancels', async () => {
    const fixture = await startMediaHostFixture();
    const owner = 9004;
    const session = openHostSession(owner, {
      hostId: fixture.hostId,
      libraryId: 'lib-media-1',
      locateOriginal: () => Promise.resolve({ entry: 99, hostId: fixture.hostId }),
    });
    onTestFinished(() => closeSession(owner));

    const response = await handleMediaRequest(
      new Request(originalURL(session.id, 'Trips/long.mov')),
      {
        openHostStream: (id, opts) => fixture.manager.openMediaStream(id, opts),
        origin: () => TEST_ORIGIN,
      },
    );
    expect(response.status).toBe(200);

    const reader = response.body?.getReader();
    const first = await reader?.read();
    expect(Buffer.from(first?.value ?? []).toString('utf8')).toContain('chunk-0|');

    await reader?.cancel();
    await expect(fixture.slowStreamAborted).resolves.toBe(true);
  });
});
