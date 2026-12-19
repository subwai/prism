import type { HostManager } from '#hosts/manager';
import {
  PREVIEW_PAYLOAD,
  startMediaHostFixture,
  VIDEO_PAYLOAD,
} from '#photos/main/media-protocol/__tests__/fake-media-host';
import type { HostMediaStreamOpener } from '#photos/main/media-protocol/host-media-response';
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
import { Readable } from 'node:stream';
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
      resolveEntryNumber: (entryId) => (entryId === 'Trips/clip.mp4' ? 42 : null),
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
      new Request(originalURL(session.id, '42'), { method: 'HEAD' }),
      deps,
    );
    expect(head.status).toBe(200);
    expect(head.headers.get('Content-Length')).toBe(String(VIDEO_PAYLOAD.byteLength));
    expect(await head.text()).toBe('');

    const partial = await handleMediaRequest(
      new Request(originalURL(session.id, '42'), { headers: { Range: 'bytes=4-11' } }),
      deps,
    );
    expect(partial.status).toBe(206);
    expect(partial.headers.get('Content-Range')).toBe(`bytes 4-11/${VIDEO_PAYLOAD.byteLength}`);
    expect(partial.headers.get('Content-Length')).toBe('8');
    expect(partial.headers.get('Accept-Ranges')).toBe('bytes');
    expect(await partial.text()).toBe('456789AB');

    const unsatisfiable = await handleMediaRequest(
      new Request(originalURL(session.id, '42'), { headers: { Range: 'bytes=500-' } }),
      deps,
    );
    expect(unsatisfiable.status).toBe(416);
    expect(unsatisfiable.headers.get('Content-Range')).toBe(`bytes */${VIDEO_PAYLOAD.byteLength}`);

    const preview = await handleMediaRequest(
      new Request(previewURL(session.id, '42', { format: 'webp', maxDimensionPx: 1280 })),
      deps,
    );
    expect(preview.status).toBe(200);
    expect(preview.headers.get('Content-Type')).toBe('image/webp');
    expect(Buffer.from(await preview.arrayBuffer())).toEqual(PREVIEW_PAYLOAD);
    expect(fixture.hostRequests).toContain(
      'GET /api/v1/previews/42?maxDimensionPx=1280&format=webp',
    );

    const queryPreview = await handleMediaRequest(
      new Request(`${originalURL(session.id, '42')}?preview=1&maxDimensionPx=2048`),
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
    });
    onTestFinished(() => closeSession(owner));

    const controller = new AbortController();
    const response = await handleMediaRequest(
      new Request(originalURL(session.id, '99'), { signal: controller.signal }),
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
    });
    onTestFinished(() => closeSession(owner));

    const response = await handleMediaRequest(new Request(originalURL(session.id, '99')), {
      openHostStream: (id, opts) => fixture.manager.openMediaStream(id, opts),
      origin: () => TEST_ORIGIN,
    });
    expect(response.status).toBe(200);

    const reader = response.body?.getReader();
    const first = await reader?.read();
    expect(Buffer.from(first?.value ?? []).toString('utf8')).toContain('chunk-0|');

    await reader?.cancel();
    await expect(fixture.slowStreamAborted).resolves.toBe(true);
  });
});

/** A host that answers every stream with `bytes`, or can't be reached when `bytes` is `null`. */
function fakeHost(bytes: string | null) {
  const asked: string[] = [];
  const openHostStream: HostMediaStreamOpener = (_hostId, options) => {
    asked.push(options.path);
    if (bytes === null) {
      return Promise.reject(new Error('connect ECONNREFUSED'));
    }
    return Promise.resolve({
      body: Readable.from([Buffer.from(bytes)]),
      close: () => null,
      headers: { 'content-type': 'image/jpeg' },
      status: 200,
    });
  };
  return { asked, deps: { openHostStream, origin: () => TEST_ORIGIN } };
}

async function sessionWithCopy(isCurrent: boolean) {
  const directory = await mkdtemp(path.join(tmpdir(), 'prism-pinned-copy-'));
  onTestFinished(() => rm(directory, { force: true, recursive: true }));
  const file = path.join(directory, 'IMG_1.jpg');
  await writeFile(file, 'kept-on-this-mac');
  const owner = 9100;
  const session = openHostSession(owner, {
    hostId: 'host-pinned',
    libraryId: 'lib-pinned',
    pinnedCopy: (entryId) =>
      Promise.resolve(entryId === 'Trips/IMG_1.jpg' ? { file, isCurrent } : null),
    resolveEntryNumber: () => 7,
  });
  onTestFinished(() => closeSession(owner));
  return session;
}

describe('pinned originals', () => {
  test('an up-to-date copy is served with no call to the host, for the original and its preview', async () => {
    const session = await sessionWithCopy(true);
    const host = fakeHost('from-host');
    const original = await handleMediaRequest(
      new Request(originalURL(session.id, 'Trips/IMG_1.jpg')),
      host.deps,
    );
    expect(await original.text()).toBe('kept-on-this-mac');
    const preview = await handleMediaRequest(
      new Request(previewURL(session.id, 'Trips/IMG_1.jpg', { maxDimensionPx: 2560 })),
      host.deps,
    );
    expect(await preview.text()).toBe('kept-on-this-mac');
    expect(host.asked).toEqual([]);
  });

  test('an older copy shows only while the host can’t be reached', async () => {
    const session = await sessionWithCopy(false);
    const online = fakeHost('from-host');
    const streamed = await handleMediaRequest(
      new Request(originalURL(session.id, 'Trips/IMG_1.jpg')),
      online.deps,
    );
    expect(await streamed.text()).toBe('from-host');

    const offline = fakeHost(null);
    const kept = await handleMediaRequest(
      new Request(originalURL(session.id, 'Trips/IMG_1.jpg')),
      offline.deps,
    );
    expect(kept.status).toBe(200);
    expect(await kept.text()).toBe('kept-on-this-mac');

    const unpinned = await handleMediaRequest(
      new Request(originalURL(session.id, 'Trips/IMG_2.jpg')),
      offline.deps,
    );
    expect(unpinned.status).toBe(502);
  });
});
