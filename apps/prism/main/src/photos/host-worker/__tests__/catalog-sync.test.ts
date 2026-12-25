import { createFakeSyncHost } from '#photos/host-worker/__tests__/fake-sync-host';
import { makeTestEntry, makeTestSpec } from '#photos/host-worker/__tests__/loopback-wire';
import { runCatalogSyncPass } from '#photos/host-worker/catalog-sync';
import { HostViews } from '#photos/host-worker/views';
import type { ViewState } from '@prism/shared';
import { describe, expect, it, onTestFinished, vi } from 'vitest';

describe('runCatalogSyncPass incremental fast path and CoW fallback', () => {
  it('applies small structural and details-only catch-ups in-place without reopening the catalog', async () => {
    vi.useFakeTimers();
    onTestFinished(() => {
      vi.useRealTimers();
    });
    const { catalogStore, client, host } = await createFakeSyncHost({ views: true });
    const views = new HostViews(catalogStore);
    onTestFinished(() => views.closeAll());

    const replaced = vi.fn();
    catalogStore.onCatalogReplaced(replaced);
    const catalogBefore = await catalogStore.withCatalog((catalog) => Promise.resolve(catalog));

    const opened = await views.open(makeTestSpec('Trips'));
    expect(opened.count).toBe(2);

    const viewUpdated = new Promise<ViewState>((resolve) => {
      const stop = views.onNewVersion((state) => {
        if (state.viewId === opened.viewId) {
          stop();
          resolve(state);
        }
      });
    });

    // 1. Small structural catch-up fits within the in-place page budget.
    host.write({
      entries: [makeTestEntry('Trips/c.jpg', 'image', '13')],
      kind: 'list',
    });
    await host.committed();
    const hostMeta = await host.call('catalogMeta');

    const { signal } = new AbortController();
    const structural = await runCatalogSyncPass({
      catalogStore,
      client,
      hostEpoch: hostMeta?.epoch ?? null,
      requestTimeoutMs: 5000,
      signal,
    });

    expect(structural.kind).toBe('updated');
    if (structural.kind !== 'updated' || structural.update.kind !== 'catchUp') {
      throw new Error('Expected in-place catch-up update.');
    }
    expect(structural.update.wasSwapped).toBe(false);
    expect(structural.update.onlyDetails).toBe(false);
    expect(catalogStore.generation).toBe(1);
    expect(replaced).not.toHaveBeenCalled();
    expect(await catalogStore.withCatalog((catalog) => Promise.resolve(catalog))).toBe(
      catalogBefore,
    );

    // Open views update through ViewQueue without reloadAfterCatalogSwap().
    await vi.advanceTimersByTimeAsync(500);
    const nextView = await viewUpdated;
    expect(nextView.count).toBe(3);
    expect(nextView.version).toBeGreaterThan(opened.version);

    // 2. Details-only catch-up (continuous EXIF pushes) also applies in-place without a swap.
    host.write({
      details: [
        {
          exif: { camera: 'Fujifilm X100VI', rating: 5 },
          id: 'Trips/a.jpg',
          modifiedMs: 2000,
          size: 4096,
        },
      ],
      kind: 'storeDetails',
    });
    await host.committed();

    const detailsOutcome = await runCatalogSyncPass({
      catalogStore,
      client,
      hostEpoch: hostMeta?.epoch ?? null,
      requestTimeoutMs: 5000,
      signal,
    });

    expect(detailsOutcome.kind).toBe('updated');
    if (detailsOutcome.kind !== 'updated' || detailsOutcome.update.kind !== 'catchUp') {
      throw new Error('Expected details-only catch-up update.');
    }
    expect(detailsOutcome.update.wasSwapped).toBe(false);
    expect(detailsOutcome.update.onlyDetails).toBe(true);
    expect(detailsOutcome.update.treeChanged).toBe(false);
    expect(catalogStore.generation).toBe(1);
    expect(replaced).not.toHaveBeenCalled();
    expect(await catalogStore.withCatalog((catalog) => Promise.resolve(catalog))).toBe(
      catalogBefore,
    );
    expect(
      await catalogStore.withCatalog((cat) => cat.call('entryAt', 'Trips/a.jpg')),
    ).toMatchObject({ id: 'Trips/a.jpg', rating: 5 });
  });

  it('falls back to CoW swap for large catch-ups, reuses prefetched pages, and preserves prior in-place writes', async () => {
    const { catalogStore, changeRequests, client, host } = await createFakeSyncHost();
    const replaced = vi.fn();
    catalogStore.onCatalogReplaced(replaced);

    // First apply a small in-place catch-up so the WAL holds committed in-place rows.
    host.write({
      entries: [makeTestEntry('Trips/in-place.jpg', 'image', '20')],
      kind: 'list',
    });
    await host.committed();
    const meta1 = await host.call('catalogMeta');
    const first = await runCatalogSyncPass({
      batchSize: 2,
      catalogStore,
      client,
      hostEpoch: meta1?.epoch ?? null,
      maxInPlacePages: 2,
      requestTimeoutMs: 5000,
      signal: AbortSignal.timeout(5000),
    });
    expect(first).toMatchObject({
      kind: 'updated',
      update: { kind: 'catchUp', wasSwapped: false },
    });
    expect(catalogStore.generation).toBe(1);

    // Now write 6 entries so with batchSize=2 (3 pages > maxInPlacePages=2) catch-up uses CoW swap.
    changeRequests.length = 0;
    host.write({
      entries: Array.from({ length: 6 }, (_unused, index) =>
        makeTestEntry(`Trips/bulk-${index}.jpg`, 'image', String(30 + index)),
      ),
      kind: 'list',
    });
    await host.committed();
    const meta2 = await host.call('catalogMeta');

    const second = await runCatalogSyncPass({
      batchSize: 2,
      catalogStore,
      client,
      hostEpoch: meta2?.epoch ?? null,
      maxInPlacePages: 2,
      requestTimeoutMs: 5000,
      signal: AbortSignal.timeout(5000),
    });

    expect(second).toMatchObject({
      kind: 'updated',
      update: { kind: 'catchUp', wasSwapped: true },
    });
    expect(catalogStore.generation).toBe(2);
    expect(replaced).toHaveBeenCalledTimes(1);
    // The 2 prefetched pages were NOT re-fetched over the network when falling back to CoW swap.
    expect(changeRequests.length).toBeLessThanOrEqual(4);
    expect(changeRequests[0]?.cursor).toBeUndefined();
    expect(changeRequests[1]?.cursor).toBeDefined();

    // Both the earlier in-place row AND all bulk rows from the CoW swap are present.
    expect(
      await catalogStore.withCatalog((cat) => cat.call('entryAt', 'Trips/in-place.jpg')),
    ).not.toBeNull();
    expect(
      await catalogStore.withCatalog((cat) => cat.call('entryAt', 'Trips/bulk-5.jpg')),
    ).not.toBeNull();
  });

  it('falls back to snapshot restore on epoch mismatch or requiresSnapshot from the host', async () => {
    const { buildSnapshot, catalogStore, client, host, setForceRequiresSnapshot } =
      await createFakeSyncHost();

    // 1. requiresSnapshot (tombstonesPruned) triggers snapshot restore when a newer snapshot exists.
    host.write({
      entries: [makeTestEntry('Trips/after-prune.jpg', 'image', '40')],
      kind: 'list',
    });
    await host.committed();
    await buildSnapshot();
    const meta1 = await host.call('catalogMeta');
    setForceRequiresSnapshot('tombstonesPruned');

    const prunedResult = await runCatalogSyncPass({
      catalogStore,
      client,
      hostEpoch: meta1?.epoch ?? null,
      requestTimeoutMs: 5000,
      signal: AbortSignal.timeout(5000),
    });
    expect(prunedResult).toEqual({ kind: 'updated', update: { kind: 'snapshot' } });
    expect(catalogStore.generation).toBe(2);
    expect(
      await catalogStore.withCatalog((cat) => cat.call('entryAt', 'Trips/after-prune.jpg')),
    ).not.toBeNull();

    // 2. Host epoch mismatch triggers snapshot restore directly without attempting catch-up.
    setForceRequiresSnapshot(null);
    const rotated = await host.call('rotateEpoch');
    host.write({
      entries: [makeTestEntry('Trips/after-rotate.jpg', 'image', '41')],
      kind: 'list',
    });
    await host.committed();
    await buildSnapshot();

    const rotatedResult = await runCatalogSyncPass({
      catalogStore,
      client,
      hostEpoch: rotated.epoch,
      requestTimeoutMs: 5000,
      signal: AbortSignal.timeout(5000),
    });
    expect(rotatedResult).toEqual({ kind: 'updated', update: { kind: 'snapshot' } });
    expect(catalogStore.generation).toBe(3);
    expect(
      await catalogStore.withCatalog((cat) => cat.call('entryAt', 'Trips/after-rotate.jpg')),
    ).not.toBeNull();
  });
});
