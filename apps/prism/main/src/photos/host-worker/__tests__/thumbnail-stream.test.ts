import { testTempDirectory } from '#photos/host-worker/__tests__/loopback-wire';
import type { HostCatalogStore } from '#photos/host-worker/catalog-store';
import { ownHost, type ReadableHost } from '#photos/host-worker/library-hosts';
import { HostThumbnailStreamer } from '#photos/host-worker/thumbnail-stream';
import { thumbnailCache } from '@prism/media';
import type { ThumbnailUpdate } from '@prism/shared';
import {
  encodeBinaryFrame,
  type SyncTransportClient,
  type ThumbnailStreamRequest,
} from '@prism/sync';
import { Readable } from 'node:stream';
import { expect, test } from 'vitest';

/**
 * A streamer whose catalog lists `ids`, and whose host has the thumbnails of `made` only. With
 * `mirrorHas`, a mirror that has only those files stands in, and numbers them 100 higher.
 */
async function openStreamer(ids: Set<string>, made: Set<string>, mirrorHas?: Set<string>) {
  const shift = mirrorHas ? 100 : 0;
  const names = ['a.jpg', 'b.jpg'];
  const listed = () =>
    names
      .filter((id) => ids.has(id))
      .map((id) => ({
        entry: names.indexOf(id) + 1,
        id,
        inode: String(names.indexOf(id) + 1),
        modifiedMs: 1000,
        size: 10,
      }));
  const catalog = {
    call: (_method: string, wanted: string[]) =>
      Promise.resolve(listed().filter(({ id }) => wanted.includes(id))),
  };
  const asked: string[][] = [];
  const client = {
    openStream: ({ body }: { body: Buffer }) => {
      const { items } = JSON.parse(body.toString()) as ThumbnailStreamRequest;
      asked.push(items.map((item) => names[item.entry - shift - 1] ?? 'unknown'));
      const frames = items.map(({ entry, thumbnailKey }) =>
        made.has(names[entry - shift - 1] ?? '')
          ? encodeBinaryFrame(
              { byteLength: 1, contentType: 'image/webp', entry, kind: 'thumbnail', thumbnailKey },
              Buffer.from('x'),
            )
          : encodeBinaryFrame({ entry, kind: 'missing', thumbnailKey }, Buffer.alloc(0)),
      );
      return Promise.resolve({ body: Readable.from(frames), close: () => null, status: 200 });
    },
  };
  const host = ownHost(
    { displayName: 'Studio', hostId: 'host-1' },
    client as unknown as SyncTransportClient,
  );
  const numbersOnMirror: ReadableHost['numbersOf'] = (entries) =>
    Promise.resolve(
      new Map(
        entries.filter(({ id }) => mirrorHas?.has(id)).map(({ entry, id }) => [id, entry + shift]),
      ),
    );
  const updates: string[] = [];
  const streamer = new HostThumbnailStreamer({
    cache: thumbnailCache(await testTempDirectory('prism-host-streamer-')),
    catalogStore: {
      withCatalog: (run: (from: typeof catalog) => unknown) => run(catalog),
    } as unknown as HostCatalogStore,
    getHost: () => (mirrorHas ? { ...host, numbersOf: numbersOnMirror } : host),
    sendThumbnail: ({ entryId, status }: ThumbnailUpdate) => updates.push(`${entryId} ${status}`),
  });
  return { asked, streamer, updates };
}

test('asks again for a thumbnail the host couldn’t make once it reconnects', async () => {
  const made = new Set<string>();
  const { asked, streamer, updates } = await openStreamer(new Set(['a.jpg']), made);
  const screen = { foldersToRead: [], shown: ['a.jpg'], views: [] };
  streamer.updateScreen(screen);
  await streamer.whenIdle();
  // Scrolling doesn't ask for it over and over.
  streamer.updateScreen(screen);
  await streamer.whenIdle();
  expect(asked).toEqual([['a.jpg']]);

  made.add('a.jpg');
  streamer.onHostOnline();
  await streamer.whenIdle();
  expect(asked).toEqual([['a.jpg'], ['a.jpg']]);
  expect(updates).toEqual(['a.jpg failed', 'a.jpg ready']);
});

test('asks for the thumbnails of entries on screen that a catalog update brought', async () => {
  const listed = new Set(['a.jpg']);
  const { asked, streamer } = await openStreamer(listed, new Set(['a.jpg', 'b.jpg']));
  streamer.updateScreen({ foldersToRead: [], shown: ['a.jpg', 'b.jpg'], views: [] });
  await streamer.whenIdle();

  listed.add('b.jpg');
  streamer.onCatalogUpdated();
  await streamer.whenIdle();
  expect(asked).toEqual([['a.jpg'], ['b.jpg']]);
});

test('streams a fresh thumbnail when a shown photo is rewritten (such as by rating it)', async () => {
  const metadata = { modifiedMs: 1000, size: 10 };
  const catalog = {
    call: (_method: string, wanted: string[]) =>
      Promise.resolve(
        wanted.includes('a.jpg') ? [{ entry: 1, id: 'a.jpg', inode: '1', ...metadata }] : [],
      ),
  };
  const askedKeys: string[] = [];
  const client = {
    openStream: ({ body }: { body: Buffer }) => {
      const { items } = JSON.parse(body.toString()) as ThumbnailStreamRequest;
      askedKeys.push(...items.map((item) => item.thumbnailKey));
      const frames = items.map(({ entry, thumbnailKey }) =>
        encodeBinaryFrame(
          { byteLength: 1, contentType: 'image/webp', entry, kind: 'thumbnail', thumbnailKey },
          Buffer.from('x'),
        ),
      );
      return Promise.resolve({ body: Readable.from(frames), close: () => null, status: 200 });
    },
  };
  const host = ownHost(
    { displayName: 'Studio', hostId: 'host-1' },
    client as unknown as SyncTransportClient,
  );
  const updates: ThumbnailUpdate[] = [];
  const streamer = new HostThumbnailStreamer({
    cache: thumbnailCache(await testTempDirectory('prism-host-streamer-rewrite-')),
    catalogStore: {
      withCatalog: (run: (from: typeof catalog) => unknown) => run(catalog),
    } as unknown as HostCatalogStore,
    getHost: () => host,
    sendThumbnail: (update: ThumbnailUpdate) => updates.push(update),
  });

  streamer.updateScreen({ foldersToRead: [], shown: ['a.jpg'], views: [] });
  await streamer.whenIdle();
  expect(askedKeys).toHaveLength(1);

  // Rewriting the file on the host changes its size and modified time, giving it a new key.
  metadata.modifiedMs = 2000;
  metadata.size = 24;
  streamer.onCatalogUpdated();
  await streamer.whenIdle();

  expect(askedKeys).toHaveLength(2);
  expect(askedKeys[1]).not.toBe(askedKeys[0]);
  expect(updates).toHaveLength(2);
  expect(updates[1]).toEqual({
    adjustmentsHash: null,
    entryId: 'a.jpg',
    status: 'ready',
    url: `media://thumbnail/${askedKeys[1]}.webp`,
  });
});

test('asks a mirror by its own numbers, and only for what it has', async () => {
  const both = new Set(['a.jpg', 'b.jpg']);
  const { asked, streamer, updates } = await openStreamer(both, both, new Set(['b.jpg']));
  streamer.updateScreen({ foldersToRead: [], shown: ['a.jpg', 'b.jpg'], views: [] });
  await streamer.whenIdle();
  expect(asked).toEqual([['b.jpg']]);
  expect(updates).toEqual(['b.jpg ready']);
});
