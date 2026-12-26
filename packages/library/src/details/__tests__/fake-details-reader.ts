import type { DetailsHandOver } from '#details/details-hand-over';
import { DetailsReader } from '#details/details-reader';
import { createShareCheck, Share } from '#disk/share/share';
import type { CarryThumbnail } from '#edits/rating';
import { Scheduler } from '#scheduler/scheduler';
import type { AdoptedPhoto, Catalog, CatalogWrite, PhotoFile, UnreadPhoto } from '@prism/catalog';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { onTestFinished } from 'vitest';

/** A photo the catalog wants read, listed at this size and time. */
export function unread(id: string, entry = 1): UnreadPhoto {
  return { entry, id, inode: null, modifiedMs: 1000, size: 50 };
}

/** The IDs of the photos a write settles: their details stored, or marked unreadable. */
export function idsSettledBy(write: CatalogWrite): string[] {
  if (write.kind === 'storeDetails') {
    return write.details.map(({ id }) => id);
  }
  if (write.kind === 'markUnreadable') {
    return write.files.map(({ id }) => id);
  }
  return [];
}

/** Temporary library folder removed automatically when the test finishes. */
export async function makeTempLibrary(prefix = 'details-reader-'): Promise<string> {
  const root = await mkdtemp(path.join(tmpdir(), prefix));
  onTestFinished(() => rm(root, { force: true, recursive: true }));
  return root;
}

export interface FakeDetailsReaderOptions {
  autoStart?: boolean;
  carryThumbnail?: CarryThumbnail;
  handOver?: DetailsHandOver;
  handedOver?: readonly AdoptedPhoto[];
  onDetailsWritten?: () => void;
  photos?: UnreadPhoto[];
  reusedIds?: readonly string[];
  root?: string;
  scheduler?: Scheduler;
  share?: Share;
}

/** A `DetailsReader` over an in-memory fake catalog that records calls, writes, carries, and skips. */
export function createFakeDetailsReader(options: FakeDetailsReaderOptions = {}) {
  const root = options.root ?? '/nowhere';
  const photos = options.photos ?? [unread('a.jpg')];
  const handedOver = options.handedOver ?? [];
  const reused = new Set(options.reusedIds);

  const controller = new AbortController();
  onTestFinished(() => controller.abort());

  const written: CatalogWrite[] = [];
  const carried: { from: string; to: string }[] = [];
  const skipped: number[][] = [];
  const catalogCalls: string[] = [];
  const settled = new Set<number>();
  const pruned = Promise.withResolvers<null>();
  let prunes = 0;

  const settle = (ids: readonly string[]) => {
    const idSet = new Set(ids);
    for (const photo of photos) {
      if (idSet.has(photo.id)) {
        settled.add(photo.entry);
      }
    }
  };

  const catalog = {
    call(method: string, ...args: unknown[]) {
      catalogCalls.push(method);
      if (method === 'photosToRead') {
        return Promise.resolve(
          photos.filter(({ entry }) => !settled.has(entry)).slice(0, args[0] as number),
        );
      }
      if (method === 'adoptHandedOver') {
        const ids = new Set((args[0] as PhotoFile[]).map(({ id }) => id));
        const adopted = handedOver.filter(({ id }) => ids.has(id));
        settle(adopted.map(({ id }) => id));
        return Promise.resolve({ adopted, leftThumbnails: [] });
      }
      if (method === 'pruneHandOvers') {
        prunes += 1;
        pruned.resolve(null);
        return Promise.resolve(0);
      }
      if (method === 'reuseDetails') {
        const ids = (args[0] as PhotoFile[]).map(({ id }) => id);
        settle(ids.filter((id) => reused.has(id)));
        return Promise.resolve(ids.filter((id) => !reused.has(id)));
      }
      if (method === 'skip') {
        const entries = args[0] as number[];
        skipped.push(entries);
        for (const entry of entries) {
          settled.add(entry);
        }
      }
      return Promise.resolve(0);
    },
    write(write: CatalogWrite) {
      written.push(write);
      settle(idsSettledBy(write));
      return 0;
    },
  } as unknown as Catalog;

  const scheduler = options.scheduler ?? new Scheduler(controller.signal);
  const reader = new DetailsReader({
    carryThumbnail:
      options.carryThumbnail ??
      ((keys) => {
        carried.push(keys);
        return Promise.resolve();
      }),
    catalog,
    handOver: options.handOver,
    onDetailsWritten: options.onDetailsWritten,
    root,
    scheduler,
    share: options.share ?? new Share(createShareCheck(root)),
    signal: controller.signal,
  });
  if (options.autoStart !== false) {
    reader.start();
  }

  return {
    carried,
    catalogCalls,
    controller,
    photos,
    pruned: pruned.promise,
    prunes: () => prunes,
    reader,
    scheduler,
    settle,
    skipped,
    written,
  };
}
