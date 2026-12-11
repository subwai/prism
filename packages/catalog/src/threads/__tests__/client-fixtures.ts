import { LIBRARY_ROOT, spec } from '#__tests__/fixtures';
import type { CatalogFiles } from '#database/connections';
import { prepareIndex } from '#database/photo-index/open';
import { prepareRatings } from '#database/ratings/open';
import { type Connect, inProcessHost } from '#threads/channels';
import { Catalog } from '#threads/client';
import { treeListingFromText } from '@prism/shared';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { onTestFinished } from 'vitest';

/** A catalog's files in a folder of their own, as the app keeps them. */
export function catalogFiles(): CatalogFiles {
  const folder = mkdtempSync(path.join(tmpdir(), 'catalog-'));
  onTestFinished(() => rmSync(folder, { force: true, recursive: true }));
  return {
    index: prepareIndex(path.join(folder, 'index.db')),
    ratings: prepareRatings(path.join(folder, 'ratings.db')),
  };
}

/** A catalog of the library at `LIBRARY_ROOT`, its hosts started by `connect`. */
export function openCatalog(files = catalogFiles(), connect: Connect = inProcessHost) {
  const catalog = new Catalog(files, LIBRARY_ROOT, connect);
  onTestFinished(() => catalog.close());
  return catalog;
}

/** Hosts on this thread whose writer answers nothing from a call to `method` until `release`. */
function heldCalls(method: string) {
  const held: (() => void)[] = [];
  const connect: Connect = (role, receive) => {
    const channel = inProcessHost(role, receive);
    return {
      close: channel.close,
      post(message) {
        const busy = held.length > 0 || ('method' in message && message.method === method);
        if (role.role === 'writer' && busy) {
          held.push(() => channel.post(message));
        } else {
          channel.post(message);
        }
      },
    };
  };
  return {
    connect,
    release() {
      for (const post of held.splice(0)) {
        post();
      }
    },
  };
}

/**
 * A catalog whose writer answers nothing from a call to `method` until `release`, and `release`.
 * Closing a catalog waits for its writes, so whatever is still held when the test ends, as when
 * it fails partway, is let through first: Vitest runs `onTestFinished` hooks last added first, so
 * this one runs before the catalog's close, and that before its folder is removed.
 */
export function openCatalogWithHeldCalls(method: string, files = catalogFiles()) {
  const { connect, release } = heldCalls(method);
  const catalog = openCatalog(files, connect);
  onTestFinished(release);
  return { catalog, release };
}

/** The IDs of the folders a tree listing sent as text holds. */
export function folders(listing: string) {
  return treeListingFromText(listing).folders.flatMap(([, subfolders]) =>
    subfolders.map(([id]) => id),
  );
}

/**
 * The entries of `directoryId` as the catalog has them, through a view of it by name, as the window
 * reads them.
 */
export async function entriesIn(catalog: Catalog, directoryId: string) {
  const viewId = crypto.randomUUID();
  const { count, version } = await catalog.call('openView', viewId, spec({ directoryId }));
  const rows = await catalog.call('viewRows', viewId, version, 0, count);
  await catalog.call('closeView', viewId);
  return rows ?? [];
}

export async function ids(catalog: Catalog, directoryId = '.') {
  return (await entriesIn(catalog, directoryId)).map((row) => row.id);
}
