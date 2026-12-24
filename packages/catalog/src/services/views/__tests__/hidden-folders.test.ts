import { details, entry, LIBRARY_ROOT, spec } from '#__tests__/fixtures';
import { Catalog } from '#threads/client';
import { defaultTrashChoices, readCoverSet, treeListingFromText } from '@prism/shared';
import { describe, expect, onTestFinished, test } from 'vitest';

function openInProcessCatalog() {
  const catalog = Catalog.inProcess({ index: ':memory:', ratings: ':memory:' }, LIBRARY_ROOT);
  onTestFinished(() => catalog.close());
  return catalog;
}

async function seedLibrary(catalog: Catalog) {
  catalog.write({
    entries: [
      entry('2024'),
      entry('OnlyHidden'),
      entry('root.jpg'),
      entry('2024/A_Private'),
      entry('2024/B_Public'),
      entry('2024/visible.jpg'),
      entry('2024/A_Private/secret.jpg'),
      entry('2024/A_Private/Deep'),
      entry('2024/A_Private/Deep/inner.jpg'),
      entry('2024/B_Public/public.jpg'),
      entry('OnlyHidden/Vault'),
      entry('OnlyHidden/Vault/hidden-only.jpg'),
    ],
    kind: 'list',
  });
  catalog.write({
    details: [
      details('2024/A_Private/secret.jpg', {
        camera: 'SecretCam',
        lens: 'SecretLens',
        rating: 5,
        tags: ['secret-tag'],
      }),
      details('2024/B_Public/public.jpg', {
        camera: 'PublicCam',
        lens: 'PublicLens',
        rating: 3,
        tags: ['public-tag'],
      }),
    ],
    kind: 'storeDetails',
  });
  await catalog.committed();
  await catalog.call('rate', '2024/A_Private', 4);
  await catalog.call('rate', '2024/B_Public', 2);
}

async function seedCoverLibrary(catalog: Catalog) {
  catalog.write({
    entries: [
      entry('Parent'),
      entry('HiddenOnlyParent'),
      entry('Parent/A_Secret'),
      entry('Parent/B_Visible'),
      entry('Parent/A_Secret/secret.jpg'),
      entry('Parent/B_Visible/visible.jpg'),
      entry('HiddenOnlyParent/Vault'),
      entry('HiddenOnlyParent/Vault/vault.jpg'),
    ],
    kind: 'list',
  });
  await catalog.committed();
}

describe('catalog hidden folder filtering', () => {
  test('excludes hidden folders and descendants from direct views, deep views, search, facets, and unread counts', async () => {
    const catalog = openInProcessCatalog();
    await seedLibrary(catalog);

    await catalog.call('setExcludedFolders', ['2024/A_Private', 'OnlyHidden/Vault']);

    // Direct view of 2024 hides A_Private.
    const direct = await catalog.call('openView', 'direct', spec({ directoryId: '2024' }));
    const directRows = await catalog.call('viewRows', 'direct', direct.version, 0, 50);
    expect(directRows?.map((row) => row.id)).toEqual(['2024/B_Public', '2024/visible.jpg']);

    // Deep view of whole library excludes every hidden photo & folder.
    const deep = await catalog.call(
      'openView',
      'deep',
      spec({ directoryId: '.', recursive: true, show: 'media' }),
    );
    const deepRows = await catalog.call('viewRows', 'deep', deep.version, 0, 50);
    expect(deepRows?.map((row) => row.id)).toEqual([
      'root.jpg',
      '2024/visible.jpg',
      '2024/B_Public/public.jpg',
    ]);
    // Unread count excludes 2024/A_Private/Deep/inner.jpg and OnlyHidden/Vault/hidden-only.jpg.
    // Remaining unread photos: root.jpg and 2024/visible.jpg -> 2.
    expect(deep.unread).toBe(2);

    // Opening a hidden folder directly returns 0 rows and empty facets.
    const locked = await catalog.call(
      'openView',
      'locked',
      spec({ directoryId: '2024/A_Private', recursive: true }),
    );
    expect(locked.count).toBe(0);
    expect(locked.unread).toBe(0);
    const lockedFacets = await catalog.call('viewFacets', 'locked');
    expect(lockedFacets?.fields.camera).toEqual([]);

    // Facets at whole-library scope exclude SecretCam, SecretLens, secret-tag, and 5-star/4-star ratings.
    const facets = await catalog.call('viewFacets', 'deep');
    expect(facets?.fields.camera).toEqual([{ count: 1, value: 'PublicCam' }]);
    expect(facets?.fields.lens).toEqual([{ count: 1, value: 'PublicLens' }]);
    expect(facets?.fields.tag).toEqual([{ count: 1, value: 'public-tag' }]);
    expect(facets?.fields.format).toEqual([{ count: 3, value: 'Photo' }]);
    // Ratings: Public photo (3★) and B_Public folder (2★); secret.jpg (5★) and A_Private (4★) excluded.
    expect(facets?.fields.rating.some(({ value }) => value === 'min5')).toBe(false);
    expect(facets?.fields.rating.some(({ value }) => value === 'min4')).toBe(false);
    expect(facets?.fields.rating).toContainEqual({ count: 1, value: 'min3' });

    // Direct lookups return null while locked.
    expect(await catalog.call('entryAt', '2024/A_Private')).toBeNull();
    expect(await catalog.call('entryAt', '2024/A_Private/secret.jpg')).toBeNull();
    expect(await catalog.call('entryNumber', '2024/A_Private/secret.jpg')).toBeNull();
    expect(await catalog.call('tile', '2024/A_Private')).toBeNull();

    // Unlocking restores everything immediately.
    await catalog.call('setExcludedFolders', []);
    const unlocked = await catalog.call('refreshView', 'deep');
    expect(unlocked).not.toBeNull();
    const unlockedRows = unlocked
      ? await catalog.call('viewRows', 'deep', unlocked.version, 0, 50)
      : null;
    expect(unlockedRows?.map((row) => row.id)).toContain('2024/A_Private/secret.jpg');
    expect(unlockedRows?.map((row) => row.id)).toContain('OnlyHidden/Vault/hidden-only.jpg');
    expect(await catalog.call('entryAt', '2024/A_Private/secret.jpg')).not.toBeNull();
  });

  test('recomputes parent folder covers and child flags in grid rows so hidden thumbnails never leak', async () => {
    const catalog = openInProcessCatalog();
    await seedCoverLibrary(catalog);

    // Before hiding: Parent borrows A_Secret's cover.
    const rootBefore = await catalog.call('openView', 'root', spec({ directoryId: '.' }));
    const rowsBefore = await catalog.call('viewRows', 'root', rootBefore.version, 0, 10);
    expect(
      rowsBefore?.find((row) => row.id === 'Parent')?.summary?.covers.map((cover) => cover.id),
    ).toEqual(['Parent/A_Secret/secret.jpg']);

    // After hiding A_Secret and Vault: Parent borrows B_Visible's cover and HiddenOnlyParent is empty.
    await catalog.call('setExcludedFolders', ['Parent/A_Secret', 'HiddenOnlyParent/Vault']);
    const rootAfter = await catalog.call('refreshView', 'root');
    const rowsAfter = rootAfter
      ? await catalog.call('viewRows', 'root', rootAfter.version, 0, 10)
      : [];
    const parentAfter = rowsAfter?.find((row) => row.id === 'Parent');
    expect(parentAfter?.summary?.covers.map((cover) => cover.id)).toEqual([
      'Parent/B_Visible/visible.jpg',
    ]);
    expect(parentAfter?.summary?.hasSubfolders).toBe(true);

    const hiddenOnlyAfter = rowsAfter?.find((row) => row.id === 'HiddenOnlyParent');
    expect(hiddenOnlyAfter?.summary?.covers).toEqual([]);
    expect(hiddenOnlyAfter?.summary?.hasSubfolders).toBe(false);
    expect(hiddenOnlyAfter?.summary?.hasEntries).toBe(false);
  });

  test('recomputes parent folder covers and child flags in whole tree listings', async () => {
    const catalog = openInProcessCatalog();
    await seedCoverLibrary(catalog);
    await catalog.call('setExcludedFolders', ['Parent/A_Secret', 'HiddenOnlyParent/Vault']);

    const listing = treeListingFromText(await catalog.listWholeTree());
    const byParent = new Map(listing.folders);
    const topFolders = byParent.get('.') ?? [];
    expect(topFolders.map(([id]) => id)).toEqual(['HiddenOnlyParent', 'Parent']);

    const parentTile = topFolders.find(([id]) => id === 'Parent')?.[2] ?? null;
    expect(parentTile).not.toBeNull();
    expect(
      parentTile ? readCoverSet(listing.covers, parentTile[2]).map((cover) => cover.id) : [],
    ).toEqual(['Parent/B_Visible/visible.jpg']);

    const hiddenOnlyTile = topFolders.find(([id]) => id === 'HiddenOnlyParent')?.[2] ?? null;
    expect(hiddenOnlyTile?.[0]).toBe(false);
    expect(hiddenOnlyTile?.[1]).toBe(false);
    expect(hiddenOnlyTile ? readCoverSet(listing.covers, hiddenOnlyTile[2]) : null).toEqual([]);
    expect(byParent.get('Parent')?.map(([id]) => id)).toEqual(['Parent/B_Visible']);
    expect(byParent.has('HiddenOnlyParent/Vault')).toBe(false);
  });

  test('trash plans never delete or list a locked hidden folder, and never mark its parent empty', async () => {
    const catalog = openInProcessCatalog();
    catalog.write({
      entries: [
        entry('Album'),
        entry('Album/Private'),
        entry('Album/trash-me.jpg'),
        entry('Album/Private/keep-secret.jpg'),
      ],
      kind: 'list',
    });
    await catalog.committed();

    await catalog.call('setExcludedFolders', ['Album/Private']);

    // Search for `trash-me` from the library root: matches Album/trash-me.jpg (the only visible
    // item in Album). Album must not be treated as empty and trashed because Album/Private is inside.
    const view = await catalog.call(
      'openView',
      'trash-search',
      spec({ directoryId: '.', recursive: true, search: 'trash-me', show: 'all' }),
    );
    const plan = await catalog.call(
      'viewTrashPlan',
      'trash-search',
      view.version,
      defaultTrashChoices('deep'),
    );
    expect(plan).not.toBeNull();
    expect(plan?.targets).toEqual(['Album/trash-me.jpg']);
    const listedIds = plan?.groups.flatMap((group) => group.rows.map((row) => row.entry.id)) ?? [];
    expect(listedIds).toEqual(['Album/trash-me.jpg']);
    expect(listedIds).not.toContain('Album');
    expect(listedIds).not.toContain('Album/Private');
  });
});
