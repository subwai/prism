import { testTempDirectory } from '#photos/host-worker/__tests__/loopback-wire';
import type { HostCatalogStore } from '#photos/host-worker/catalog-store';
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

/** A streamer whose catalog lists `ids`, and whose host has the thumbnails of `made` only. */
async function openStreamer(ids: Set<string>, made: Set<string>) {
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
      asked.push(items.map((item) => names[item.entry - 1] ?? ''));
      const frames = items.map(({ entry, thumbnailKey }) =>
        made.has(names[entry - 1] ?? '')
          ? encodeBinaryFrame(
              { byteLength: 1, contentType: 'image/webp', entry, kind: 'thumbnail', thumbnailKey },
              Buffer.from('x'),
            )
          : encodeBinaryFrame({ entry, kind: 'missing', thumbnailKey }, Buffer.alloc(0)),
      );
      return Promise.resolve({ body: Readable.from(frames), close: () => null, status: 200 });
    },
  };
  const updates: string[] = [];
  const streamer = new HostThumbnailStreamer({
    cache: thumbnailCache(await testTempDirectory('prism-host-streamer-')),
    catalogStore: {
      withCatalog: (run: (from: typeof catalog) => unknown) => run(catalog),
    } as unknown as HostCatalogStore,
    getClient: () => client as unknown as SyncTransportClient,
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
