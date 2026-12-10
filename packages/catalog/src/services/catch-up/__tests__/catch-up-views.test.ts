import { entry, spec } from '#__tests__/fixtures';
import { STANDALONE_ROOT } from '#database/connections';
import { prepareHostCatalog } from '#database/photo-index/open';
import type { CatchUpCursor, CatchUpPage } from '#services/catch-up/types';
import { buildSnapshotFromFile } from '#services/snapshots/build-snapshot';
import { restoreSnapshot } from '#services/snapshots/restore-snapshot';
import { Catalog } from '#threads/client';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { expect, onTestFinished, test } from 'vitest';

test('Catalog.applyCatchUpPages defers view rebuilds until catch-up finishes and emits one update', async () => {
  const directory = await mkdtemp(path.join(tmpdir(), 'catch-up-views-'));
  onTestFinished(() => rm(directory, { force: true, recursive: true }));
  const hostFile = path.join(directory, 'host.db');
  const snapshotFile = path.join(directory, 'initial.db.zst');
  const clientFile = path.join(directory, 'client.db');

  const hostPrepared = prepareHostCatalog(hostFile);
  if (hostPrepared.kind !== 'ready') {
    throw new Error('Expected ready host.');
  }
  const host = Catalog.inProcess(hostPrepared.files, STANDALONE_ROOT, { views: false });
  onTestFinished(() => host.close());
  host.write({
    entries: [entry('Trips'), entry('Trips/a.jpg'), entry('Trips/b.jpg')],
    kind: 'list',
  });
  await host.committed();

  await buildSnapshotFromFile(hostFile, { outputFile: snapshotFile });
  await restoreSnapshot({ snapshotFile, targetFile: clientFile });

  const clientPrepared = prepareHostCatalog(clientFile);
  if (clientPrepared.kind !== 'ready') {
    throw new Error('Expected ready client.');
  }
  const client = Catalog.inProcess(clientPrepared.files, STANDALONE_ROOT);
  onTestFinished(() => client.close());

  const viewUpdates: number[] = [];
  client.onEvent((event) => {
    if (event.view.viewId === 'main') {
      viewUpdates.push(event.view.count);
    }
  });

  const initial = await client.call('openView', 'main', spec({ directoryId: 'Trips' }));
  expect(initial.count).toBe(2);
  viewUpdates.length = 0;

  const startMeta = await client.call('catalogMeta');
  host.write({
    entries: [entry('Trips/c.jpg'), entry('Trips/d.jpg'), entry('Trips/e.jpg')],
    kind: 'list',
  });
  await host.committed();

  const pages: CatchUpPage[] = [];
  let cursor: CatchUpCursor | undefined;
  let upToChangeNumber: number | undefined;
  for (;;) {
    const response = await host.call('readChangesSince', {
      cursor,
      expectedEpoch: startMeta?.epoch,
      limit: 1,
      sinceChangeNumber: startMeta?.changeNumber ?? 0,
      upToChangeNumber,
    });
    if (response.kind !== 'page') {
      throw new Error('Expected catch-up page.');
    }
    pages.push(response.page);
    ({ toChangeNumber: upToChangeNumber } = response.page);
    if (!response.page.hasMore || !response.page.nextCursor) {
      break;
    }
    cursor = response.page.nextCursor;
  }
  expect(pages.length).toBeGreaterThanOrEqual(3);

  const applied = await client.call('applyCatchUpPages', pages);
  expect(applied.appliedRows).toBeGreaterThanOrEqual(3);
  const refreshed = await client.call('refreshView', 'main');
  expect(refreshed?.count).toBe(5);
  // Only a single view rebuild happened for the entire multi-page catch-up.
  expect(viewUpdates).toEqual([5]);
});
