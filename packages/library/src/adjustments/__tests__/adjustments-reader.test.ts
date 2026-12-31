import { AdjustmentsReader } from '#adjustments/adjustments-reader';
import {
  createFakeDetailsReader,
  makeTempLibrary,
  unread,
} from '#details/__tests__/fake-details-reader';
import { parseEmbeddedAdjustments } from '#details/read-photo-details';
import { createShareCheck, Share } from '#disk/share/share';
import { Scheduler } from '#scheduler/scheduler';
import { Catalog, type CatalogWrite, type UnreadAdjustments } from '@prism/catalog';
import { writeFile } from 'node:fs/promises';
import path from 'node:path';
import sharp from 'sharp';
import { expect, onTestFinished, test } from 'vitest';

const EDITED_XMP =
  '<?xpacket begin="\uFEFF" id="W5M0MpCehiHzreSzNTczkc9d"?>' +
  '<x:xmpmeta xmlns:x="adobe:ns:meta/"><rdf:RDF xmlns:rdf="http://www.w3.org/1999/02/22-rdf-syntax-ns#">' +
  '<rdf:Description rdf:about="" xmlns:crs="http://ns.adobe.com/camera-raw-settings/1.0/" ' +
  'crs:ProcessVersion="15.4" crs:HasSettings="True" crs:Exposure2012="+1.25" ' +
  'crs:HasCrop="True" crs:CropTop="0.1" crs:CropLeft="0.1" crs:CropBottom="0.9" crs:CropRight="0.9" ' +
  'crs:LensProfileEnable="1"/></rdf:RDF></x:xmpmeta><?xpacket end="w"?>';

const NEUTRAL_XMP =
  '<x:xmpmeta xmlns:x="adobe:ns:meta/"><rdf:RDF xmlns:rdf="http://www.w3.org/1999/02/22-rdf-syntax-ns#">' +
  '<rdf:Description rdf:about="" xmlns:crs="http://ns.adobe.com/camera-raw-settings/1.0/" ' +
  'crs:ProcessVersion="15.4" crs:HasSettings="False"/></rdf:RDF></x:xmpmeta>';

const ALREADY_APPLIED_XMP =
  '<?xpacket begin="\uFEFF" id="W5M0MpCehiHzreSzNTczkc9d"?>' +
  '<x:xmpmeta xmlns:x="adobe:ns:meta/"><rdf:RDF xmlns:rdf="http://www.w3.org/1999/02/22-rdf-syntax-ns#">' +
  '<rdf:Description rdf:about="" xmlns:crs="http://ns.adobe.com/camera-raw-settings/1.0/" ' +
  'crs:ProcessVersion="15.4" crs:HasSettings="True" crs:AlreadyApplied="True" crs:Exposure2012="+1.50"/>' +
  '</rdf:RDF></x:xmpmeta><?xpacket end="w"?>';

function sidecarItem(
  entry: number,
  id: string,
  sidecarName: string,
  size: number,
  modifiedMs = 1000,
): UnreadAdjustments {
  return {
    entry,
    id,
    sidecarInode: String(entry),
    sidecarModifiedMs: modifiedMs,
    sidecarName,
    sidecarSize: size,
    source: 'sidecar',
  };
}

function withEmbeddedXmp(jpeg: Buffer, packet: string): Buffer {
  const content = Buffer.concat([
    Buffer.from('http://ns.adobe.com/xap/1.0/\0', 'latin1'),
    Buffer.from(packet, 'utf8'),
  ]);
  const header = Buffer.from([0xff, 0xe1, 0, 0]);
  header.writeUInt16BE(content.length + 2, 2);
  return Buffer.concat([jpeg.subarray(0, 2), header, content, jpeg.subarray(2)]);
}

function storedAdjustmentsOf(written: readonly CatalogWrite[]) {
  return written.flatMap((write) => (write.kind === 'storeAdjustments' ? write.adjustments : []));
}

function createFakeAdjustmentsReader(options: {
  items: UnreadAdjustments[];
  root: string;
  scheduler?: Scheduler;
  share?: Share;
  autoStart?: boolean;
}) {
  const controller = new AbortController();
  onTestFinished(() => controller.abort());
  const written: CatalogWrite[] = [];
  const settled = new Set<number>();
  const catalog = {
    call(method: string, ...args: unknown[]) {
      if (method === 'unreadAdjustments') {
        const after = args[0] as number;
        const limit = args[1] as number;
        return Promise.resolve(
          options.items
            .filter((item) => item.entry > after && !settled.has(item.entry))
            .slice(0, limit),
        );
      }
      return Promise.resolve(null);
    },
    write(write: CatalogWrite) {
      written.push(write);
      if (write.kind === 'storeAdjustments') {
        const ids = new Set(write.adjustments.map((adj) => adj.id));
        for (const item of options.items) {
          if (ids.has(item.id)) {
            settled.add(item.entry);
          }
        }
      }
      return 0;
    },
  } as unknown as Catalog;
  const share = options.share ?? new Share(createShareCheck(options.root));
  const scheduler =
    options.scheduler ?? new Scheduler(controller.signal, (error) => share.failedOffline(error));
  const reader = new AdjustmentsReader({
    catalog,
    root: options.root,
    scheduler,
    share,
    signal: controller.signal,
  });
  if (options.autoStart !== false) {
    reader.start();
  }
  return { controller, reader, scheduler, share, written };
}

test('reads and parses edited, neutral, and unreadable sidecars with stats guards', async () => {
  const root = await makeTempLibrary('adjustments-reader-');
  await writeFile(path.join(root, 'edited.xmp'), EDITED_XMP);
  await writeFile(path.join(root, 'neutral.xmp'), NEUTRAL_XMP);

  const items: UnreadAdjustments[] = [
    sidecarItem(1, 'edited.cr3', 'edited.xmp', Buffer.byteLength(EDITED_XMP)),
    sidecarItem(2, 'neutral.cr3', 'neutral.xmp', Buffer.byteLength(NEUTRAL_XMP)),
    sidecarItem(3, 'missing.cr3', 'missing.xmp', 99, 2000),
  ];
  const { reader, written } = createFakeAdjustmentsReader({ items, root });
  await reader.whenIdle();

  const byId = new Map(storedAdjustmentsOf(written).map((item) => [item.id, item]));

  expect(byId.get('edited.cr3')).toMatchObject({
    hasUnsupported: true,
    readState: 1,
    sidecarModifiedMs: 1000,
    sidecarSize: Buffer.byteLength(EDITED_XMP),
    source: 'sidecar',
  });
  expect(byId.get('edited.cr3')?.adjustmentsHash).toMatch(/^[0-9a-f]{32}$/u);
  expect(JSON.parse(byId.get('edited.cr3')?.adjustmentsJson ?? '{}')).toMatchObject({
    crop: { angle: 0, bottom: 0.9, left: 0.1, right: 0.9, top: 0.1 },
    tone: { exposure: 1.25 },
    unsupported: ['lens-profile'],
  });

  expect(byId.get('neutral.cr3')).toMatchObject({
    adjustmentsHash: null,
    adjustmentsJson: null,
    hasUnsupported: false,
    readState: 1,
    source: 'sidecar',
  });

  expect(byId.get('missing.cr3')).toMatchObject({
    adjustmentsHash: null,
    adjustmentsJson: null,
    hasUnsupported: false,
    readState: 2,
    sidecarModifiedMs: 2000,
    sidecarSize: 99,
    source: 'sidecar',
  });
});

test('skips sidecars without marking unreadable when the share is offline and retries when online', async () => {
  const root = await makeTempLibrary('adjustments-offline-');
  const sidecarPath = path.join(root, 'shot.xmp');
  let online = false;
  const share = new Share(() =>
    Promise.resolve(online ? { folderAtRoot: 'vol:1', state: 'online' } : { state: 'offline' }),
  );
  const item = sidecarItem(1, 'shot.cr3', 'shot.xmp', Buffer.byteLength(EDITED_XMP));

  // Scheduler without offline re-queue surfaces the error to AdjustmentsReader, verifying it skips
  // instead of marking unreadable while offline, and retries once the share comes back online.
  const controller = new AbortController();
  onTestFinished(() => controller.abort());
  const { reader, written } = createFakeAdjustmentsReader({
    items: [item],
    root,
    scheduler: new Scheduler(controller.signal, () => Promise.resolve(false)),
    share,
  });
  await reader.whenIdle();
  expect(written).toEqual([]);

  // Volume returns with the sidecar file present.
  await writeFile(sidecarPath, EDITED_XMP);
  online = true;
  await share.check();
  reader.retrySkipped();
  await reader.whenIdle();

  const stored = storedAdjustmentsOf(written);
  expect(stored).toHaveLength(1);
  expect(stored[0]?.readState).toBe(1);
  expect(stored[0]?.adjustmentsHash).toMatch(/^[0-9a-f]{32}$/u);
});

test('stale sidecar write is rejected by the catalog and re-read cleanly', async () => {
  const root = await makeTempLibrary('adjustments-stale-');
  const catalog = Catalog.inProcess({ index: ':memory:', ratings: ':memory:' }, root);
  onTestFinished(() => catalog.close());

  await writeFile(path.join(root, 'a.xmp'), EDITED_XMP);
  const metadata = { accessedMs: 1, createdMs: 1, inode: '1', modifiedMs: 1, size: 10 };
  catalog.write({
    entries: [{ id: 'a.cr3', kind: 'file', metadata, name: 'a.cr3', parentId: '.' }],
    kind: 'list',
  });
  const sidecar = {
    id: 'a.cr3',
    sidecarInode: '1',
    sidecarModifiedMs: 2000,
    sidecarName: 'a.xmp',
    sidecarSize: 500,
  };
  catalog.write({ kind: 'upsertSidecars', sidecars: [sidecar] });
  // A stale write with old stats (1000 / 100) must be ignored so read_state stays 0.
  catalog.write({
    adjustments: [
      {
        adjustmentsHash: 'stale-hash',
        adjustmentsJson: '{}',
        hasUnsupported: false,
        id: 'a.cr3',
        readState: 1,
        sidecarModifiedMs: 1000,
        sidecarSize: 100,
        source: 'sidecar',
      },
    ],
    kind: 'storeAdjustments',
  });
  await catalog.committed();

  const controller = new AbortController();
  onTestFinished(() => controller.abort());
  const reader = new AdjustmentsReader({
    catalog,
    root,
    scheduler: new Scheduler(controller.signal),
    share: new Share(createShareCheck(root)),
    signal: controller.signal,
  });
  reader.start();
  await reader.whenIdle();
  await catalog.committed();

  const row = await catalog.call('entryAdjustmentsAt', 'a.cr3');
  expect(row?.readState).toBe(1);
  expect(row?.adjustmentsHash).not.toBe('stale-hash');
  expect(row?.adjustmentsHash).toMatch(/^[0-9a-f]{32}$/u);
});

test('embedded XMP stores active adjustments and ignores AlreadyApplied and unedited JPEGs', async () => {
  expect(parseEmbeddedAdjustments('baked.jpg', ALREADY_APPLIED_XMP)).toBeUndefined();
  expect(parseEmbeddedAdjustments('plain.jpg', NEUTRAL_XMP)).toBeUndefined();
  expect(parseEmbeddedAdjustments('edited.jpg', EDITED_XMP)).toMatchObject({
    hasUnsupported: true,
    id: 'edited.jpg',
    readState: 1,
    source: 'embedded',
  });

  // End-to-end check through DetailsReader on real tiny JPEGs.
  const root = await makeTempLibrary('embedded-xmp-details-');
  const baseJpeg = await sharp({ create: { background: 'red', channels: 3, height: 8, width: 8 } })
    .jpeg()
    .toBuffer();
  await Promise.all([
    writeFile(path.join(root, 'edited.jpg'), withEmbeddedXmp(baseJpeg, EDITED_XMP)),
    writeFile(path.join(root, 'baked.jpg'), withEmbeddedXmp(baseJpeg, ALREADY_APPLIED_XMP)),
    writeFile(path.join(root, 'plain.jpg'), baseJpeg),
  ]);

  const { reader, written } = createFakeDetailsReader({
    photos: [unread('edited.jpg', 1), unread('baked.jpg', 2), unread('plain.jpg', 3)],
    root,
  });
  await reader.whenIdle();

  // Only `edited.jpg` gets a `storeAdjustments` write; `baked.jpg` and `plain.jpg` produce zero rows.
  const stored = storedAdjustmentsOf(written);
  expect(stored).toHaveLength(1);
  expect(stored[0]).toMatchObject({
    hasUnsupported: true,
    id: 'edited.jpg',
    readState: 1,
    source: 'embedded',
  });
  expect(stored[0]?.adjustmentsHash).toMatch(/^[0-9a-f]{32}$/u);
});
