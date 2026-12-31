import type { HostMediaStreamOpener } from '#photos/main/media-protocol/host-media-response';
import { handleMediaRequest, originalURL } from '#photos/main/media-protocol/media-protocol';
import { closeSession, openHostSession } from '#photos/main/sessions';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { Readable } from 'node:stream';
import { describe, expect, onTestFinished, test } from 'vitest';

const TEST_ORIGIN = 'app://app';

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
    locateOriginal: () =>
      Promise.resolve({ entry: 7, hostId: 'host-pinned', needsConversion: false }),
    pinnedCopy: (entryId) =>
      Promise.resolve(
        entryId === 'Trips/IMG_1.jpg' ? { file, isCurrent, needsConversion: false } : null,
      ),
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
      new Request(
        `media://preview/${session.id}/${encodeURIComponent('Trips/IMG_1.jpg')}?maxDimensionPx=2560`,
      ),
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

test('an original comes from a mirror once its host can’t be reached', async () => {
  // The host goes away before anything noticed; by the time that fails, a mirror was found.
  const places = [
    { entry: 7, hostId: 'primary', needsConversion: false },
    { entry: 31, hostId: 'mirror', needsConversion: false },
  ];
  const asked: string[] = [];
  const owner = 9200;
  const session = openHostSession(owner, {
    hostId: 'primary',
    libraryId: 'lib-1',
    locateOriginal: () => Promise.resolve(places.shift() ?? null),
  });
  onTestFinished(() => closeSession(owner));
  const mirror = fakeHost('from-mirror');
  const response = await handleMediaRequest(
    new Request(originalURL(session.id, 'Trips/IMG_1.jpg')),
    {
      ...mirror.deps,
      openHostStream: (hostId, options) => {
        asked.push(`${hostId} ${options.path}`);
        return hostId === 'mirror'
          ? mirror.deps.openHostStream(hostId, options)
          : Promise.reject(new Error('connect ECONNREFUSED'));
      },
    },
  );
  expect(await response.text()).toBe('from-mirror');
  expect(asked).toEqual(['primary /api/v1/originals/7', 'mirror /api/v1/originals/31']);
});

test('a RAW or edited photo is asked for converted, screen-sized to look at and whole to zoom in', async () => {
  const owner = 9300;
  const session = openHostSession(owner, {
    hostId: 'primary',
    libraryId: 'lib-1',
    locateOriginal: () => Promise.resolve({ entry: 7, hostId: 'primary', needsConversion: true }),
  });
  onTestFinished(() => closeSession(owner));
  const host = fakeHost('converted');
  const original = originalURL(session.id, 'Trips/IMG_1.CR3');
  await handleMediaRequest(new Request(original), host.deps);
  await handleMediaRequest(
    new Request(`${original.replace('original', 'preview')}?maxDimensionPx=2560`),
    host.deps,
  );
  expect(host.asked).toEqual([
    '/api/v1/previews/7?full=1',
    '/api/v1/previews/7?maxDimensionPx=2560',
  ]);
});

test('an edited photo is asked for without its edits, a JPEG as its own file', async () => {
  const owner = 9400;
  const session = openHostSession(owner, {
    hostId: 'primary',
    libraryId: 'lib-1',
    locateOriginal: () => Promise.resolve({ entry: 7, hostId: 'primary', needsConversion: true }),
  });
  onTestFinished(() => closeSession(owner));
  const host = fakeHost('unedited');
  const jpeg = originalURL(session.id, 'Trips/IMG_1.jpg');
  const raw = originalURL(session.id, 'Trips/IMG_1.CR3');
  for (const url of [
    `${jpeg}?unedited=1`,
    `${raw}?unedited=1`,
    `${raw.replace('original', 'preview')}?unedited=1&maxDimensionPx=2560`,
  ]) {
    await handleMediaRequest(new Request(url), host.deps);
  }
  expect(host.asked).toEqual([
    '/api/v1/originals/7',
    '/api/v1/previews/7?full=1&unedited=1',
    '/api/v1/previews/7?maxDimensionPx=2560&unedited=1',
  ]);
});
