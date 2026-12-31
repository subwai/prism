import type { HostMediaStreamOpener } from '#photos/main/media-protocol/host-media-response';
import { handleMediaRequest, originalURL } from '#photos/main/media-protocol/media-protocol';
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
import { Readable } from 'node:stream';
import { describe, expect, onTestFinished, test } from 'vitest';

const TEST_ORIGIN = 'app://app';
const VIDEO_PAYLOAD = Buffer.from('0123456789ABCDEFGHIJKLMNOPQRSTUVWXYZ');
const PREVIEW_PAYLOAD = Buffer.from('fake-webp-preview-bytes');

/** In-memory fake of `openHostStream` handling originals, byte ranges, previews, and slow streams. */
function fakeMediaHost() {
  const hostRequests: string[] = [];
  const slowStreamAborted = Promise.withResolvers<boolean>();

  const openHostStream: HostMediaStreamOpener = (_hostId, options) => {
    const method = options.method ?? 'GET';
    hostRequests.push(`${method} ${options.path}`);

    if (options.path.startsWith('/api/v1/previews/')) {
      return Promise.resolve({
        body: Readable.from([PREVIEW_PAYLOAD]),
        close: () => null,
        headers: {
          'content-length': String(PREVIEW_PAYLOAD.byteLength),
          'content-type': 'image/webp',
        },
        status: 200,
      });
    }

    if (options.path === '/api/v1/originals/99') {
      let sentFirst = false;
      const body = new Readable({
        destroy(error, callback) {
          slowStreamAborted.resolve(true);
          callback(error);
        },
        read() {
          if (!sentFirst) {
            sentFirst = true;
            this.push(Buffer.from('chunk-0|'));
          }
        },
      });
      return Promise.resolve({
        body,
        close: () => {
          slowStreamAborted.resolve(true);
          body.destroy();
        },
        headers: { 'content-type': 'video/quicktime' },
        status: 200,
      });
    }

    const range = options.headers?.range;
    if (range) {
      const match = /^bytes=(?<start>\d+)-(?<end>\d*)$/u.exec(range);
      const start = Number(match?.groups?.start ?? 0);
      const end = match?.groups?.end ? Number(match.groups.end) : VIDEO_PAYLOAD.byteLength - 1;
      if (start >= VIDEO_PAYLOAD.byteLength || end < start) {
        return Promise.resolve({
          body: Readable.from([]),
          close: () => null,
          headers: { 'content-range': `bytes */${VIDEO_PAYLOAD.byteLength}` },
          status: 416,
        });
      }
      const slice = VIDEO_PAYLOAD.subarray(start, end + 1);
      return Promise.resolve({
        body: Readable.from([slice]),
        close: () => null,
        headers: {
          'accept-ranges': 'bytes',
          'content-length': String(slice.byteLength),
          'content-range': `bytes ${start}-${end}/${VIDEO_PAYLOAD.byteLength}`,
          'content-type': 'video/mp4',
        },
        status: 206,
      });
    }

    return Promise.resolve({
      body: method === 'HEAD' ? Readable.from([]) : Readable.from([VIDEO_PAYLOAD]),
      close: () => null,
      headers: {
        'accept-ranges': 'bytes',
        'content-length': String(VIDEO_PAYLOAD.byteLength),
        'content-type': 'video/mp4',
      },
      status: 200,
    });
  };

  return {
    deps: { openHostStream, origin: () => TEST_ORIGIN },
    hostId: 'host-media-1',
    hostRequests,
    slowStreamAborted: slowStreamAborted.promise,
  };
}

describe('Host session and media: protocol streaming', () => {
  test('serves cached thumbnails from the local 5 GB cache with zero host network calls', async () => {
    const fixture = fakeMediaHost();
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
      locateOriginal: () =>
        Promise.resolve({ entry: 99, hostId: fixture.hostId, needsConversion: false }),
    });
    onTestFinished(() => closeSession(owner));

    expect(sessionStorageKey(session)).toBe(`host:${fixture.hostId}:lib-media-1`);
    expect(sessionWithId(session.id)).toBe(session);

    const deps = { ...fixture.deps, thumbnailCache: () => cache };
    const byKeyResponse = await handleMediaRequest(
      new Request(`media://thumbnail/${key}.webp`),
      deps,
    );
    expect(byKeyResponse.status).toBe(200);
    expect(Buffer.from(await byKeyResponse.arrayBuffer())).toEqual(thumbBytes);

    const byEntryResponse = await handleMediaRequest(
      new Request(`media://thumbnail/${session.id}/42?thumbnailKey=${key}`),
      deps,
    );
    expect(byEntryResponse.status).toBe(200);
    expect(Buffer.from(await byEntryResponse.arrayBuffer())).toEqual(thumbBytes);

    // Cache miss returns 404 immediately without touching the host.
    const missResponse = await handleMediaRequest(
      new Request(`media://thumbnail/${session.id}/42?thumbnailKey=${'b'.repeat(64)}`),
      deps,
    );
    expect(missResponse.status).toBe(404);
    expect(fixture.hostRequests).toEqual([]);
  });

  test('streams full originals, HEAD headers, byte ranges (206/416), and previews', async () => {
    const fixture = fakeMediaHost();
    const owner = 9002;
    const session = openHostSession(owner, {
      hostId: fixture.hostId,
      libraryId: 'lib-media-1',
      locateOriginal: (entryId) =>
        Promise.resolve(
          entryId === 'Trips/clip.mp4'
            ? { entry: 42, hostId: fixture.hostId, needsConversion: false }
            : null,
        ),
    });
    onTestFinished(() => closeSession(owner));

    const full = await handleMediaRequest(
      new Request(originalURL(session.id, 'Trips/clip.mp4')),
      fixture.deps,
    );
    expect(full.status).toBe(200);
    expect(full.headers.get('Access-Control-Allow-Origin')).toBe(TEST_ORIGIN);
    expect(full.headers.get('Accept-Ranges')).toBe('bytes');
    expect(full.headers.get('Content-Type')).toBe('video/mp4');
    expect(full.headers.get('Content-Length')).toBe(String(VIDEO_PAYLOAD.byteLength));
    expect(Buffer.from(await full.arrayBuffer())).toEqual(VIDEO_PAYLOAD);

    const head = await handleMediaRequest(
      new Request(originalURL(session.id, 'Trips/clip.mp4'), { method: 'HEAD' }),
      fixture.deps,
    );
    expect(head.status).toBe(200);
    expect(head.headers.get('Content-Length')).toBe(String(VIDEO_PAYLOAD.byteLength));
    expect(await head.text()).toBe('');

    const partial = await handleMediaRequest(
      new Request(originalURL(session.id, 'Trips/clip.mp4'), { headers: { Range: 'bytes=4-11' } }),
      fixture.deps,
    );
    expect(partial.status).toBe(206);
    expect(partial.headers.get('Content-Range')).toBe(`bytes 4-11/${VIDEO_PAYLOAD.byteLength}`);
    expect(partial.headers.get('Content-Length')).toBe('8');
    expect(partial.headers.get('Accept-Ranges')).toBe('bytes');
    expect(await partial.text()).toBe('456789AB');

    const unsatisfiable = await handleMediaRequest(
      new Request(originalURL(session.id, 'Trips/clip.mp4'), { headers: { Range: 'bytes=500-' } }),
      fixture.deps,
    );
    expect(unsatisfiable.status).toBe(416);
    expect(unsatisfiable.headers.get('Content-Range')).toBe(`bytes */${VIDEO_PAYLOAD.byteLength}`);

    const preview = await handleMediaRequest(
      new Request(
        `media://preview/${session.id}/${encodeURIComponent('Trips/clip.mp4')}?maxDimensionPx=1280&format=webp`,
      ),
      fixture.deps,
    );
    expect(preview.status).toBe(200);
    expect(preview.headers.get('Content-Type')).toBe('image/webp');
    expect(Buffer.from(await preview.arrayBuffer())).toEqual(PREVIEW_PAYLOAD);
    expect(fixture.hostRequests).toContain(
      'GET /api/v1/previews/42?maxDimensionPx=1280&format=webp',
    );

    const queryPreview = await handleMediaRequest(
      new Request(`${originalURL(session.id, 'Trips/clip.mp4')}?preview=1&maxDimensionPx=2048`),
      fixture.deps,
    );
    expect(queryPreview.status).toBe(200);
    expect(Buffer.from(await queryPreview.arrayBuffer())).toEqual(PREVIEW_PAYLOAD);
    expect(fixture.hostRequests).toContain('GET /api/v1/previews/42?maxDimensionPx=2048');
  });

  test('cancels the upstream stream when the request AbortSignal aborts mid-stream', async () => {
    const fixture = fakeMediaHost();
    const owner = 9003;
    const session = openHostSession(owner, {
      hostId: fixture.hostId,
      libraryId: 'lib-media-1',
      locateOriginal: () =>
        Promise.resolve({ entry: 99, hostId: fixture.hostId, needsConversion: false }),
    });
    onTestFinished(() => closeSession(owner));

    const controller = new AbortController();
    const response = await handleMediaRequest(
      new Request(originalURL(session.id, 'Trips/long.mov'), { signal: controller.signal }),
      fixture.deps,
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

  test('cancels the upstream stream when the Web ReadableStream reader cancels', async () => {
    const fixture = fakeMediaHost();
    const owner = 9004;
    const session = openHostSession(owner, {
      hostId: fixture.hostId,
      libraryId: 'lib-media-1',
      locateOriginal: () =>
        Promise.resolve({ entry: 99, hostId: fixture.hostId, needsConversion: false }),
    });
    onTestFinished(() => closeSession(owner));

    const response = await handleMediaRequest(
      new Request(originalURL(session.id, 'Trips/long.mov')),
      fixture.deps,
    );
    expect(response.status).toBe(200);

    const reader = response.body?.getReader();
    const first = await reader?.read();
    expect(Buffer.from(first?.value ?? []).toString('utf8')).toContain('chunk-0|');

    await reader?.cancel();
    await expect(fixture.slowStreamAborted).resolves.toBe(true);
  });
});
