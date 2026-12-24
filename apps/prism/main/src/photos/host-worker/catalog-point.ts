import type { HostCatalogStore } from '#photos/host-worker/catalog-store';

/** Where the catalog is: its epoch and its last change number. */
export interface CatalogPoint {
  epoch: string;
  changeNumber: number;
}

/** Where the catalog in `catalogStore` is now. */
export async function catalogPointOf(catalogStore: HostCatalogStore): Promise<CatalogPoint> {
  const meta = await catalogStore.withCatalog((reader) => reader.call('catalogMeta'));
  return { changeNumber: meta?.changeNumber ?? 0, epoch: meta?.epoch ?? '' };
}
