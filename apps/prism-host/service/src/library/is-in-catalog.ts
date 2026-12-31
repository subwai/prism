import {
  type CatalogLookup,
  findCatalogEntryInFolder,
  findCatalogSidecarInFolder,
} from '@prism/catalog';
import { isSidecarName } from '@prism/library';
import { placeOf } from '@prism/shared';

/** Whether the catalog has `id`, as an entry or as a photo's sidecar, which is never an entry. */
export function isInCatalog(lookupDb: CatalogLookup, id: string): boolean {
  const { name, parentId: folderId } = placeOf(id);
  return (
    findCatalogEntryInFolder(lookupDb, { folderId, name }) !== null ||
    (isSidecarName(name) &&
      findCatalogSidecarInFolder(lookupDb, { folderId, sidecarName: name }) !== null)
  );
}
