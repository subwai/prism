import { entry, spec } from '#__tests__/fixtures';
import { prepareHostCatalog } from '#database/photo-index/open';
import { type Connect, inProcessHost } from '#threads/channels';
import { Catalog } from '#threads/client';
import type { CatalogThreadRole } from '#threads/host';
import { defaultTrashChoices } from '@prism/shared';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { expect, onTestFinished, test } from 'vitest';

async function standaloneFiles() {
  const directory = await mkdtemp(path.join(tmpdir(), 'views-opt-'));
  onTestFinished(() => rm(directory, { force: true, recursive: true }));
  const prepared = prepareHostCatalog(path.join(directory, 'host.db'));
  if (prepared.kind !== 'ready') {
    throw new Error('Expected ready catalog.');
  }
  return prepared.files;
}

test('Catalog with views: false never spawns a views host while supporting reads and writes', async () => {
  const files = await standaloneFiles();
  const roles: CatalogThreadRole['role'][] = [];
  const trackingConnect: Connect = (role, receive) => {
    roles.push(role.role);
    return inProcessHost(role, receive);
  };

  const catalog = new Catalog(files, '/', trackingConnect, { views: false });
  onTestFinished(() => catalog.close());

  catalog.write({ entries: [entry('Trips'), entry('Trips/a.jpg')], kind: 'list' });
  await catalog.committed();

  expect(await catalog.call('entryAt', 'Trips/a.jpg')).toMatchObject({ id: 'Trips/a.jpg' });
  const meta = await catalog.call('catalogMeta');
  expect(meta?.changeNumber).toBeGreaterThan(0);

  // Only writer and reader were started; no views host was created.
  expect(roles).toEqual(['writer', 'reader']);

  // View operations fail clearly when views are disabled.
  await expect(catalog.call('openView', 'v1', spec())).rejects.toThrow(/Views are disabled/u);
  await expect(catalog.call('viewTrashPlan', 'v1', 1, defaultTrashChoices())).rejects.toThrow(
    /Views are disabled/u,
  );
  await expect(catalog.call('viewTrashFiles', 'v1', 1, defaultTrashChoices())).rejects.toThrow(
    /Views are disabled/u,
  );
});

test('a Trash plan of a scope is made with views disabled, as Prism Host checks Trash notes', async () => {
  const files = await standaloneFiles();
  const catalog = new Catalog(files, '/', inProcessHost, { views: false });
  onTestFinished(() => catalog.close());
  catalog.write({
    entries: [entry('Trips'), entry('Trips/a.jpg'), entry('Trips/b.jpg'), entry('Trips/keep.png')],
    kind: 'list',
  });
  await catalog.committed();

  const plan = await catalog.call(
    'scopeTrashPlan',
    spec({ directoryId: 'Trips', search: '.jpg' }),
    defaultTrashChoices('direct'),
  );

  expect(plan.targets.toSorted()).toEqual(['Trips/a.jpg', 'Trips/b.jpg']);
});

test('Catalog with default views: true still opens views normally', async () => {
  const files = await standaloneFiles();
  const catalog = Catalog.inProcess(files, '/');
  onTestFinished(() => catalog.close());

  catalog.write({ entries: [entry('a.jpg'), entry('b.jpg')], kind: 'list' });
  await catalog.committed();

  const view = await catalog.call('openView', 'v1', spec());
  expect(view.count).toBe(2);
  await catalog.call('closeView', 'v1');
});
